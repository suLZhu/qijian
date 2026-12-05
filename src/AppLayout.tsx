import {CompanionCircle,type CircleReply} from './CompanionCircle'
import {WindowHome, windowMoment} from './WindowHome'
import recordWindow from './assets/window-record.webp'
import {useShellSwipe} from './useShellSwipe'
import {ExpandableTextarea} from './ExpandableTextarea'
import {ReservedAppLock, ReservedAutonomy, SettingsTools} from './SettingsControls'
import {PhotoAlbum} from './PhotoAlbum'
import {addAlbumPhoto,ALBUM_LIMIT} from './albumStore.mjs'
import { AssistantEmotionBadge } from './AssistantEmotionBadge'
import { TokenUsageDetails } from './TokenUsageDetails'
import { MessageEditDialog } from './MessageEditDialog'
import { MessageReasoning } from './MessageReasoning'
import { TokenUsageHistory,TokenUsageList } from './TokenUsageHistory'
import { collectTokenUsage,RECENT_TOKEN_LIMIT,type TokenMessage } from './tokenUsageHistory'
import { ChatDisplaySettings, useChatDisplay } from './ChatDisplay'
import { formatMessageTime, saveChatDisplay } from './chatDisplayPrefs.mjs'
import { Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type CSSProperties, type ComponentType } from 'react'
import { apiFetch, assetUrl } from './apiBase.mjs'
import { RichText } from './RichText'
import { cleanupMessageText } from './messageCleanup.mjs'
import { readChatAttachment } from './chatAttachment'
import { LEGACY_ASSISTANTS, migrateLocalStorage } from './assistantIdentity'
import './uiTokens.css'
import './AppLayout.css'
import './ChatStationery.css'
import './FlowerNotes.css'
import { defaultFlower } from './layout/flowerNotes'
import './ChatQuickPanels.css'
import './SettingsForm.css'
import { AssistantIconsContext, IconBook, IconMore, IconPlug, IconBack, IconChevronRight, IconArrowBottom, IconClose, IconMenu, IconPlus, IconSend, IconStop, IconSettings, IconPhoto, IconFile, IconVideo, IconMic, IconGrid, IconEmoji, IconTrash, IconEdit, IconCheck, IconRefresh, IconVolume, IconShare, IconSwitch, IconPin, IconPinOff, IconArchive } from './icons'
import { settingItems, settingTabs, assistantSettingTabs, settingsDirectoryLabels, type SettingsSection } from './layout/sections'
import { confirmDialog } from './uiDialog'
import './WorkflowToolbar.css'
import { pushBackHandler, handleBack } from './backStack.mjs'
import { PhoneDesktop, ChatWidget, usePhoneWidgetTitle, type OpenPhoneApp, type PhoneBuiltin } from './PhoneDesktop'
import { IconSmartphone, IconPalette, IconChat, IconDatabase, IconLedger, IconMemory, IconCalendar, IconLock, IconFolder, IconActivity, IconInfo, type IconProps } from './icons'
import type {WidgetBridge} from './phoneWidgetBridge.mjs'
import type {MemorySpaceTab} from './MemorySpace'
import { EmojiPicker } from './EmojiPicker'
import { PhoneCallOverlay, PhoneCallPage } from './PhoneCalls'
import { usePhoneCalls } from './usePhoneCalls'
import { VoiceMessage } from './VoiceMessage'
import { ComposerVoiceRecorder } from './ComposerVoiceRecorder'
import { ChatPoster } from './ChatPoster'

const rootPages=[['circle','三人圈子'],['home','主页'],['phone','小手机'],['settings','设置']] as const
const settingsIcons:Record<SettingsSection,ComponentType<IconProps>>={
  '外观与主题':IconPalette,'聊天与消息':IconChat,'供应商与订阅':IconDatabase,'模型功能':IconGrid,'AI 用量账本':IconLedger,
  '世界书与 MCP':IconBook,'记忆管理':IconMemory,'工作流':IconCalendar,'应用锁':IconLock,
  '安卓原生设置':IconSmartphone,'数据与连接':IconFolder,'诊断与维护':IconActivity,'关于栖间':IconInfo,
}
const MAIN_WINDOW_KEY='ai-home.home.mainWindow.v1'
const READ_LETTERS_KEY='ai-home.home.readLetters.v1'
type View = 'circle' | 'home' | 'chat' | 'phone' | 'phone-call' | 'memory-space' | 'album' | 'settings' | 'theme' | 'profile'
type Person = string
type AssistantView = { id: string; name: string; avatar?:string }
type MessageView = TokenMessage&{ content:string; reasoning?:string; contextNote?:string; taskDetails?:string; attachments?:Attachment[] }
type ConversationView = { archived?: boolean; id: string; title: string; messages: MessageView[]; updatedAt?:string }
type Attachment = { name:string; type:string; size:number; preview?:string; dataUrl?:string; textContent?:string; assetId?:string; widgetId?:string; voiceTranscript?:string }
type AppLayoutProps = {
  vendorPageTitle?:string
  modelLabel?:string
  showAssistantEmotion?:boolean
  renderModelPicker?:(close:()=>void)=>ReactNode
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
  openChatSignal?:number
  openSettingsSignal?:number
  openSubscriptionSignal?:number
  onViewChange?:(view:Exclude<View,'circle'>)=>void
  renderSystem?: () => ReactNode
  renderMemorySpace?: (person:string,tab:MemorySpaceTab)=>ReactNode
  onTranscribeVoice?: (person:string,file:File,signal:AbortSignal)=>Promise<string>
  onSendVoice?: (person:string,conversationId:string,file:File,text:string)=>Promise<boolean>
  onSharePhoneWidget?:(person:string,widgetId:string)=>boolean
  onPhoneWidgetEvent?:WidgetBridge
  onCircleReply?:CircleReply
  onSpeak?: (person:string,text:string,signal:AbortSignal)=>Promise<Blob>
  onVoiceTurn?: (person:string,conversationId:string,file:File,signal:AbortSignal)=>Promise<Blob>
  onResolveCallConversation?: (assistantId:string,preferredId?:string)=>string|null
  renderSettings?: (section: string, person: string) => ReactNode
  renderWorkflow?: (scope: string, defaultAssistant: string, requestNew: number) => ReactNode
  renderProfile?: (person: string) => ReactNode
  renderBackup?: () => ReactNode
  renderResource?:(kind:'world'|'mcp', worldAssistant?:string)=>ReactNode
  renderBinding?: (kind:'world'|'mcp')=>ReactNode
  assistants?: AssistantView[]
  conversations?: Record<string,ConversationView[]>
  activeIds?: Record<string,string>
  person?: string
  messages?: MessageView[]
  draft?: string
  sending?: boolean
  generationStage?: string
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
  onPersonChange?: (id:string)=>void
  onConversationChange?: (id:string,assistantId?:string)=>void
  onCreateConversation?: (assistantId?:string)=>void
  onArchiveConversation?: (id: string, archived: boolean, assistantId?:string) => void
  onDeleteConversation?: (id:string,assistantId?:string)=>void|Promise<void>
  onDraftChange?: (value:string)=>void
  onSend?: (text:string,attachments:Attachment[],onUserAccepted?:()=>void)=>void|Promise<unknown>
}
function stored<T>(key:string, fallback:T):T { try { return JSON.parse(localStorage.getItem(key) || '') as T } catch { return fallback } }
function readAssistantState() {
  migrateLocalStorage()
  const assistants = stored<AssistantView[]>('ai-home.assistants', LEGACY_ASSISTANTS.map(a => ({...a})))
  const conversations = stored<Record<string,ConversationView[]>>('ai-home.conversations', {})
  const activeIds = stored<Record<string,string>>('ai-home.activeConversationIds', {})
  return { assistants: assistants.length ? assistants : LEGACY_ASSISTANTS.map(a=>({...a})), conversations, activeIds }
}


const DRAWER_PINS_KEY='ai-home.drawer.conversationPins'
function readDrawerPins(){
  const saved=stored<unknown>(DRAWER_PINS_KEY,{})
  const entries=saved&&typeof saved==='object'&&!Array.isArray(saved)?Object.entries(saved):[]
  return Object.fromEntries(entries.filter(([,pins])=>Array.isArray(pins)).map(([owner,pins])=>[owner,pins.filter((id:unknown)=>typeof id==='string') as string[]]))
}
function conversationActivity(conversation:ConversationView){
  let latest=''
  let latestMs=-Infinity
  for(const message of conversation.messages||[]){
    if((message.role!=='user'&&message.role!=='assistant')||(!message.content?.trim()&&!message.attachments?.length))continue
    const at=message.at||message.usage?.at||''
    const ms=Date.parse(at)
    if(ms>latestMs){latest=at;latestMs=ms}
  }
  return latest||(Number.isFinite(Date.parse(conversation.updatedAt||''))?conversation.updatedAt!:'')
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
function incomingStamp(messages:MessageView[]|undefined){
  if(!messages?.length)return ''
  for(let i=messages.length-1;i>=0;i--){
    const message=messages[i]
    if(message.role==='assistant'&&(message.content?.trim()||message.attachments?.length))
      return message.id||message.at||message.usage?.at||''
  }
  return ''
}
function drawerTime(iso:string,fallbackDate:Date){
  if(!iso)return '—'
  const date=new Date(iso)
  const time=date.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false})
  if(date.toDateString()===fallbackDate.toDateString())return time
  const year=date.getFullYear()===fallbackDate.getFullYear()?'':(String(date.getFullYear()).slice(-2)+'/')
  return year+(date.getMonth()+1)+'/'+date.getDate()+' '+time
}
const drawerConversationKey=(owner:string,id:string)=>JSON.stringify([owner,id])


export default function AppLayout(props:AppLayoutProps = {}) {
  const [view, setView] = useState<View>(()=>{try{return sessionStorage.getItem('ai-home.afterRestoreSection')==='data'?'settings':'home'}catch{return 'home'}})
  useEffect(() => { props.onViewChange?.(view==='circle'?'home':view) }, [view, props.onViewChange])
  const [storedData] = useState(readAssistantState)
  const data = { assistants: props.assistants || storedData.assistants, conversations: props.conversations || storedData.conversations, activeIds: props.activeIds || storedData.activeIds }
  const people = data.assistants.map(a=>a.id)
  const [mainWindow,setMainWindow]=useState(()=>stored<string>(MAIN_WINDOW_KEY,''))
  const mainOwner=people.includes(mainWindow)?mainWindow:people[0]||''
  const [readLetters,setReadLetters]=useState(()=>stored<Record<string,string>|null>(READ_LETTERS_KEY,{})||{})
  function pinWindow(owner:string){
    setMainWindow(owner)
    try{localStorage.setItem(MAIN_WINDOW_KEY,JSON.stringify(owner))}catch{/* current session stays pinned */}
  }
  const [localPerson, setLocalPerson] = useState<Person>(()=>readAssistantState().assistants[0]?.id || LEGACY_ASSISTANTS[0].id)
  const person = props.person || localPerson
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
  const livePhoneTitle=usePhoneWidgetTitle(person,phoneApp?.id)
  const [phoneNotice,setPhoneNotice]=useState('')
  const [sharedWidget,setSharedWidget]=useState<{person:string;id:string}|null>(null)
  useEffect(()=>{if(view==='chat'&&sharedWidget)setSharedWidget(null)},[view,sharedWidget])
  const [phoneOnline,setPhoneOnline]=useState(()=>navigator.onLine)
  useEffect(()=>{
    const sync=()=>setPhoneOnline(navigator.onLine)
    window.addEventListener('online',sync);window.addEventListener('offline',sync)
    return()=>{window.removeEventListener('online',sync);window.removeEventListener('offline',sync)}
  },[])
  useEffect(()=>{setPhoneApp(null);setPhoneNotice('');setSharedWidget(null)},[person])
  const [memoryTab,setMemoryTab]=useState<MemorySpaceTab>('memory')
  const [modelOpen,setModelOpen]=useState(false)
  const [conversationMenu,setConversationMenu]=useState<string|null>(null)
  const [rename,setRename]=useState<{assistantId:string;id:string;title:string}|null>(null)
  const [clock,setClock]=useState(()=>new Date())
  useEffect(()=>{const timer=window.setInterval(()=>setClock(new Date()),15000);return()=>window.clearInterval(timer)},[])
  const [drawer, setDrawer] = useState(false)
  const [drawerPins,setDrawerPins]=useState(readDrawerPins)
  const drawerPanel=useRef<HTMLElement>(null)
  const drawerOpener=useRef<HTMLButtonElement>(null)
  function closeDrawer(restoreFocus=false){
    setDrawer(false);setConversationMenu(null);setRename(null)
    if(restoreFocus)drawerOpener.current?.focus({preventScroll:true})
  }
  useEffect(()=>{
    if(!drawer)return
    drawerPanel.current?.focus({preventScroll:true})
    function onKey(event:KeyboardEvent){
      const dialog=(document.activeElement as HTMLElement|null)?.closest('[role=dialog]')
      if(dialog&&dialog!==drawerPanel.current)return
      if(event.key==='Escape'){
        if(handleBack()){event.preventDefault();event.stopPropagation()}
        return
      }
      if(event.key!=='Tab')return
      const elements=Array.from(drawerPanel.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),summary')||[])
        .filter(element=>element.getClientRects().length>0&&(!element.closest('details:not([open])')||element.tagName==='SUMMARY'))
      const first=elements[0],last=elements.at(-1)
      if(!first)return
      const focus=document.activeElement
      if(event.shiftKey?(focus===first||focus===drawerPanel.current):(focus===last||!drawerPanel.current?.contains(focus))){
        event.preventDefault()
        ;(event.shiftKey?last:first)?.focus()
      }
    }
    document.addEventListener('keydown',onKey)
    return ()=>document.removeEventListener('keydown',onKey)
  },[drawer])
  useEffect(()=>{
    if(!drawer||!conversationMenu)return
    function outside(event:PointerEvent){
      if((event.target as Element|null)?.closest('[data-qj-conversation-menu]')?.getAttribute('data-qj-conversation-menu')!==conversationMenu){
        setConversationMenu(null)
      }
    }
    document.addEventListener('pointerdown',outside)
    const scroller=drawerPanel.current?.querySelector('.qj-drawer-groups')
    const activeMenu=Array.from(scroller?.querySelectorAll('[data-qj-conversation-menu]')||[])
      .find(group=>group.getAttribute('data-qj-conversation-menu')===conversationMenu)?.querySelector('.qj-conversation-menu')
    if(activeMenu){
      const viewport=activeMenu.closest('.qj-drawer-groups.split .qj-conversation-list')||scroller
      if(viewport){
        const bounds=viewport.getBoundingClientRect()
        const menu=activeMenu.getBoundingClientRect()
        if(menu.bottom>bounds.bottom)viewport.scrollTop+=menu.bottom-bounds.bottom
      }
    }
    return ()=>document.removeEventListener('pointerdown',outside)
  },[drawer,conversationMenu])
  function toggleDrawerPin(assistantId:string,conversationId:string){
    const ids=drawerPins[assistantId]||[]
    const updated={...drawerPins,[assistantId]:ids.includes(conversationId)?ids.filter(id=>id!==conversationId):[...ids,conversationId]}
    setDrawerPins(updated)
    try{localStorage.setItem(DRAWER_PINS_KEY,JSON.stringify(updated))}catch{/* pin order is still available for the current session */}
  }
  const [section, setSection] = useState<string | null>(()=>{try{if(sessionStorage.getItem('ai-home.afterRestoreSection')==='data'){sessionStorage.removeItem('ai-home.afterRestoreSection');return '数据与连接'}}catch{}return null})
  const [subsection,setSubsection]=useState('')
  const [workflowScope,setWorkflowScope]=useState('')
  const [workflowNew,setWorkflowNew]=useState(0)
  const [toolsOpen, setToolsOpen] = useState(false)
  const [voiceScope,setVoiceScope]=useState<string|null>(null)
  const [imageChoices,setImageChoices]=useState(false)
  useEffect(()=>{if(!toolsOpen)setImageChoices(false)},[toolsOpen])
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
  const [bindingPanel,setBindingPanel]=useState<'world'|'mcp'|null>(null)
  useEffect(() => {
    if (!props.openChatSignal) return
    setView('chat')
    setSection(null)
    setDrawer(false)
    setToolsOpen(false)
    setBindingPanel(null)
  }, [props.openChatSignal])
  useEffect(() => {
    if (!props.openSettingsSignal) return
    setView('settings')
    setSection('数据与连接')
    setDrawer(false)
    setToolsOpen(false)
    setBindingPanel(null)
  }, [props.openSettingsSignal])
  useEffect(()=>{
    if(!props.openSubscriptionSignal)return
    setView('settings');setSection('供应商与订阅');setSubsection('')
    setDrawer(false);setToolsOpen(false);setModelOpen(false);setBindingPanel(null)
  },[props.openSubscriptionSignal])
  const [conversation, setConversation] = useState<{assistantId:string;id:string}|null>(null)
  const availableConversations = data.conversations[person] || []
  const chosenId=conversation?.assistantId===person?conversation.id:''
  const activeConversationId=(props.onConversationChange&&data.activeIds[person])||chosenId||data.activeIds[person]
  const activeConversation=availableConversations.find(c=>!c.archived&&c.id===activeConversationId)||availableConversations.find(c=>!c.archived)
  const scope=JSON.stringify([person,activeConversation?.id||''])
  useEffect(()=>{setVoiceScope(null);setEmojiOpen(false);setToolsOpen(false);setTokensOpen(false)},[scope,view])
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
    onOpening:()=>{setToolsOpen(false);setVoiceScope(null);setEmojiOpen(false);setModelOpen(false);stopSpeech();setSpeechStatus('')},
  })
  async function speak(text:string){
    if(!props.onSpeak||!text.trim())return
    stopSpeech();const controller=new AbortController();speechAbort.current=controller;setSpeechStatus('正在生成语音…')
    try{const blob=await props.onSpeak(person,text,controller.signal);if(controller.signal.aborted)return;const url=URL.createObjectURL(blob);speechUrl.current=url;const player=new Audio(url);speechPlayer.current=player;player.onended=()=>{if(speechPlayer.current===player){stopSpeech();setSpeechStatus('')}};await player.play();if(!controller.signal.aborted)setSpeechStatus('正在播放语音')}
    catch(error){if(!controller.signal.aborted){stopSpeech();setSpeechStatus(error instanceof Error?error.message:'语音播放失败')}}
  }
  const [attachmentDrafts,setAttachmentDrafts]=useState<Record<string,Attachment[]>>({})
  const attachments=attachmentDrafts[scope]||[]
  const [messageAction,setMessageAction]=useState<{scope:string;id:string}|null>(null)
  const [messageEdit,setMessageEdit]=useState<{scope:string;id:string;text:string;canResend:boolean}|null>(null)
  useEffect(()=>{setMessageEdit(null);setMessageAction(null)},[scope,view])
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
  const [albumNotice,setAlbumNotice]=useState<{scope:string;text:string}>()
  const savingAlbum=useRef(new Set<string>())
  async function saveChatPhoto(attachment:Attachment,message:MessageView,index:number){
    const id=JSON.stringify([scope,message.id||index,attachment.assetId||attachment.name,index])
    if(savingAlbum.current.has(id))return
    savingAlbum.current.add(id)
    try{
      const raw=attachment.assetId?'/api/attachments/'+encodeURIComponent(attachment.assetId):attachment.preview||attachment.dataUrl||''
      if(!raw)throw Error('聊天图片原件不可用')
      const response=raw.startsWith('/api/')?await apiFetch(raw,{credentials:'include'}):await fetch(assetUrl(raw))
      if(!response.ok || Number(response.headers.get('content-length'))>ALBUM_LIMIT)throw Error('无法读取 12 MB 以内的图片原件')
      const blob=await response.blob()
      const nearby=actualMessages.slice(0,actualMessages.indexOf(message)+1).reverse().find(row=>row.content?.trim())
      const line=nearby?.content.trim().split(/[。！？\n]/)[0].slice(0,160)||'来自聊天图片'
      const date=message.at?.slice(0,10)
      await addAlbumPhoto(person,blob,{note:line,...(/^\d{4}-\d{2}-\d{2}$/.test(date||'')?{date}: {})})
      setAlbumNotice({scope,text:'已存入私人相册'})
    }catch(error){setAlbumNotice({scope,text:error instanceof Error?error.message:'无法保存照片'})}
    finally{savingAlbum.current.delete(id)}
  }

  const [readingFiles,setReadingFiles] = useState(false)
  const imagePicker=useRef<HTMLInputElement>(null)
  const filePicker=useRef<HTMLInputElement>(null)
  const cameraPicker=useRef<HTMLInputElement>(null)
  async function addFiles(list:FileList|null){
    if(!list)return
    setReadingFiles(true);setAttachmentError(null)
    const added:Attachment[]=[]
    try {
      for(const file of Array.from(list).slice(0,8-attachments.length)){
        try { added.push(await readChatAttachment(file)) }
        catch (error) { setAttachmentError({scope,message:file.name+' · '+(error instanceof Error?error.message:'附件读取失败')}) }
      }
      setAttachments(old=>[...old,...added].slice(0,8))
    }catch(error){setAttachmentError({scope,message:error instanceof Error?error.message:'附件读取失败'})}
    finally{setReadingFiles(false);if(imagePicker.current)imagePicker.current.value='';if(filePicker.current)filePicker.current.value='';if(cameraPicker.current)cameraPicker.current.value=''}
  }
  const actualMessages = props.messages || activeConversation?.messages || stored<Record<string,MessageView[]>>('ai-home.messages', {})[activeConversation?.id || ''] || []
  const readLetterKey=activeConversation?.id?drawerConversationKey(person,activeConversation.id):''
  const openLetterStamp=view==='chat'?incomingStamp(actualMessages):''
  useEffect(()=>{
    if(!readLetterKey||!openLetterStamp||readLetters[readLetterKey]===openLetterStamp)return
    const next={...readLetters,[readLetterKey]:openLetterStamp}
    setReadLetters(next)
    try{localStorage.setItem(READ_LETTERS_KEY,JSON.stringify(next))}catch{/* read marker stays for this session */}
  },[readLetterKey,openLetterStamp,readLetters])
  const draft = props.draft ?? ''
  useLayoutEffect(()=>{
    const field=composeRef.current, shell=field?.closest<HTMLElement>('.qj-preview'), composer=field?.closest<HTMLElement>('.qj-composer')
    if(!field||!shell||!composer)return
    const fit=()=>{
      const style=getComputedStyle(field), line=parseFloat(style.lineHeight)||20
      const pad=parseFloat(style.paddingTop)+parseFloat(style.paddingBottom)
      const keyboard=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--app-keyboard-height'))||0
      const usable=Math.min(shell.clientHeight,window.visualViewport?.height??window.innerHeight,window.innerHeight-keyboard)
      const max=usable<380?4:usable<480?5:6, min=usable<320?2:3
      field.style.height='0px'
      field.style.height=Math.max(pad+min*line,Math.min(field.scrollHeight,pad+max*line))+'px'
      shell.style.setProperty('--chat-composer-height',composer.offsetHeight+'px')
    }
    fit()
    const observer=new MutationObserver(fit)
    observer.observe(document.documentElement,{attributes:true,attributeFilter:['style','data-keyboard','data-keyboard-native']})
    window.addEventListener('resize',fit);window.visualViewport?.addEventListener('resize',fit)
    return ()=>{observer.disconnect();window.removeEventListener('resize',fit);window.visualViewport?.removeEventListener('resize',fit);shell.style.removeProperty('--chat-composer-height')}
  },[draft,scope,view,selection?.scope,voiceScope,props.appearanceStyle,props.assistantAppearanceStyle])
  const tokenHistoryView=view==='settings'&&section==='诊断与维护'&&subsection==='Token 用量'
  const tokenRows=tokensOpen||tokenHistoryView?collectTokenUsage(
    (tokenHistoryView?people:[person]).flatMap(owner=>{
      const conversations=data.conversations[owner]||[]
      if(tokensOpen&&!activeConversation)return [...conversations.map(c=>({assistantId:owner,conversationId:c.id,messages:c.messages})),{assistantId:owner,conversationId:'',messages:actualMessages}]
      return conversations.map(c=>({assistantId:owner,conversationId:c.id,messages:tokensOpen&&c.id===activeConversation?.id?actualMessages:c.messages}))
    })
  ):[]
  const visibleChatScope=useRef('')
  visibleChatScope.current=view==='chat'?scope:''
  const submit = async () => {
    const text=draft.trim()
    if((!text&&!attachments.length)||readingFiles||!props.onSend)return
    let accepted=false
    const onAccepted=()=>{
      if(accepted)return
      accepted=true
      if(attachments.length)setAttachments(old=>old.filter(attachment=>!attachments.includes(attachment)))
      if(visibleChatScope.current===scope)jumpToLatest()
    }
    const result=await props.onSend(text,attachments,onAccepted)
    if(result==='ok')onAccepted()
  }
  const mainRef = useRef<HTMLElement>(null)
  const chatRef = useRef<HTMLDivElement>(null)
  const followLatest = useRef(true)
  const lastScroll = useRef({top:0,viewport:0,height:0})
  const [readingHistory,setReadingHistory]=useState<{scope:string;count:number}|null>(null)
  const readingThisHistory=readingHistory?.scope===scope?readingHistory:null
  const readingAnchor=useRef<{element:HTMLElement;offset:number}|null>(null)
  const [historyWindow, setHistoryWindow] = useState({ scope: '', limit: 40 })
  const baseHistoryLimit = historyWindow.scope === scope ? historyWindow.limit : 40
  // Keep the visible history window stable if a new message arrives while reading older ones.
  const historyLimit = baseHistoryLimit + (readingThisHistory ? Math.max(0,actualMessages.length-readingThisHistory.count) : 0)
  const display = useChatDisplay()
  const stage = props.generationStage
  const showGeneration = props.sending && stage !== 'streaming'
  const generationLabel = stage === 'tools' ? '调用工具' : stage === 'connecting' ? '连接中' : '准备中'

  const historyStart = Math.max(0, actualMessages.length - historyLimit)

  function rememberReadingPosition(main:HTMLElement){
    const frame=main.getBoundingClientRect()
    const element=Array.from(main.querySelectorAll<HTMLElement>('.qj-message')).find(row=>row.getBoundingClientRect().bottom>frame.top)
    readingAnchor.current=element?{element,offset:element.getBoundingClientRect().top-frame.top}:null
  }

  function pauseChatFollow(){
    const main=mainRef.current
    if(!main)return
    followLatest.current=false
    rememberReadingPosition(main)
    setReadingHistory(current=>current?.scope===scope?current:{scope,count:actualMessages.length})
  }

  function loadOlderMessages(){
    pauseChatFollow()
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
  function captureScroll(main:HTMLElement){
    lastScroll.current={top:main.scrollTop,viewport:main.clientHeight,height:main.scrollHeight}
  }

  function settleChatLayout(main:HTMLElement){
    if(followLatest.current){
      main.scrollTop=main.scrollHeight
    }else{
      const anchor=readingAnchor.current
      if(anchor&&main.contains(anchor.element)){
        const top=main.getBoundingClientRect().top
        const delta=anchor.element.getBoundingClientRect().top-top-anchor.offset
        if(Math.abs(delta)>.5)main.scrollTop+=delta
        // If the new height forced a clamp, keep the actual reachable position.
        anchor.offset=anchor.element.getBoundingClientRect().top-top
      }else rememberReadingPosition(main)
    }
    captureScroll(main)
  }

  function jumpToLatest(){
    followLatest.current=true
    readingAnchor.current=null
    setReadingHistory(null)
    if(mainRef.current)settleChatLayout(mainRef.current)
  }

  useLayoutEffect(()=>{
    const main=mainRef.current,content=chatRef.current
    if(view!=='chat'||!main||!content)return
    jumpToLatest()
    // Layout changes never switch modes: the default is to follow the latest.
    // Resize changes can come from streamed text, unfolded reasoning, media
    // decoding, or the composer and native keyboard resizing the viewport.
    const observer=new ResizeObserver(()=>settleChatLayout(main))
    observer.observe(content)
    observer.observe(main)
    return ()=>observer.disconnect()
  },[scope,view])

  useLayoutEffect(()=>{
    if(view==='chat'&&mainRef.current)settleChatLayout(mainRef.current)
  },[actualMessages.length,historyLimit,scope,view])

  function openSection(name: string) {
    if (view === 'settings' && !section) settingsScrollRef.current = mainRef.current?.scrollTop || 0
    setSubsection('')
    if(name==='工作流'){setWorkflowScope('');setWorkflowNew(0)}
    setSection(name)
  }

  const profileReturn = useRef<View>('home')
  function go(route: View | 'room') {
    const next:View=route==='room'?'phone':route
    if(next==='phone'&&view!=='phone-call'&&view!=='album'&&view!=='memory-space')phoneReturn.current=view==='chat'?'chat':'home'
    setPhoneApp(null);setPhoneNotice('')
    if (next === 'profile' && view !== 'profile') profileReturn.current = view
    setModelOpen(false)
    setView(next)
    setSection(null)
    setDrawer(false)
    setToolsOpen(false)
    setEmojiOpen(false)
    setBindingPanel(null)
  }
  const rootIndex=rootPages.findIndex(([route])=>route===view)
  const rootSwipe=rootIndex>=0&&!section&&!phoneApp&&!drawer&&!phoneCalls.active
  const entryDirection=useRef<0|-1|1>(0)
  useShellSwipe(mainRef,rootSwipe,delta=>{
    const destination=rootPages[rootIndex+delta]
    if(!destination||document.querySelector('[aria-modal="true"]'))return
    entryDirection.current=delta
    go(destination[0])
  })
  useLayoutEffect(()=>{
    const direction=entryDirection.current
    entryDirection.current=0
    const main=mainRef.current
    if(!direction||!main||window.matchMedia('(prefers-reduced-motion: reduce)').matches)return
    const animation=main.animate?.([{transform:'translateX('+(22*direction)+'%)',opacity:.55},{transform:'none',opacity:1}],{duration:230,easing:'ease-out'})
    return ()=>animation?.cancel()
  },[view])
  function openPhoneApp(app:PhoneBuiltin){
    if(app==='messages'){
      if(!activeConversation) {if(props.onCreateConversation)props.onCreateConversation();else setPerson(person)}
      go('chat');return
    }
    if(app==='album'||app==='phone-call'){go(app);return}
    memorySpaceReturn.current='phone';setMemoryTab(app);go('memory-space')
  }
  function openAssistantChat(assistantId:string,conversationId?:string){
    if(conversationId){
      setConversation({assistantId,id:conversationId})
      if(props.onConversationChange)props.onConversationChange(conversationId,assistantId)
      else setPerson(assistantId)
    }else{
      setConversation(null)
      setPerson(assistantId)
    }
    closeDrawer()
    go('chat')
  }
  function createAssistantChat(assistantId:string){
    setConversation(null)
    if(props.onCreateConversation)props.onCreateConversation(assistantId)
    else setPerson(assistantId)
    closeDrawer()
    go('chat')
  }
  const backState = useRef<()=>boolean>(()=>false)
  useLayoutEffect(()=>{ backState.current=()=>{
    if(phoneCalls.dismiss())return true
    if(modelOpen){setModelOpen(false);return true}
    if(conversationMenu&&drawer){
      const buttons=drawerPanel.current?.querySelectorAll<HTMLButtonElement>('[data-qj-conversation-menu] > .qj-conversation-more')
      Array.from(buttons||[]).find(button=>button.parentElement?.getAttribute('data-qj-conversation-menu')===conversationMenu)?.focus({preventScroll:true})
      setConversationMenu(null)
      return true
    }
    if(rename){setRename(null);return true}
    if(messageEdit){setMessageEdit(null);return true}
    if(messageAction){setMessageAction(null);return true}
    if(selection){setSelection(null);return true}
    if(pendingEdit){setPendingEdit(null);return true}
    if(bindingPanel){setBindingPanel(null);return true}
    if(voiceScope===scope){setVoiceScope(null);return true}
    if(emojiOpen){setEmojiOpen(false);return true}
    if(tokensOpen){setTokensOpen(false);return true}
    if(toolsOpen){if(imageChoices)setImageChoices(false);else setToolsOpen(false);return true}
    if(drawer){closeDrawer(true);return true}
    if(section){setSection(null);return true}
    if(view==='profile'){go(profileReturn.current);return true}
    if(view==='phone'){
      if(phoneApp){setPhoneApp(null);setPhoneNotice('');return true}
      go(phoneReturn.current);return true
    }
    if(view==='phone-call'){go('phone');return true}
    if(view==='album'){go('phone');return true}
    if(view==='memory-space'){go(memorySpaceReturn.current);return true}
    if(view==='theme'){go('settings');return true}
    if(view!=='home'){go('home');return true}
    return false
  } })
  useEffect(()=>pushBackHandler(()=>backState.current()),[])
  const title = view === 'circle' ? '三人圈子' : view === 'home' ? '栖间' : view === 'chat' ? displayName(person) : view === 'phone' ? (livePhoneTitle||phoneApp?.title||'小手机') : view==='phone-call' ? '电话' : view==='memory-space' ? (memoryTab==='dream'?'夜梦回响':'记忆回廊') : view==='album' ? '私人相册' :
    view === 'settings' ? (section==='供应商与订阅'&&props.vendorPageTitle?props.vendorPageTitle:section || '设置') :
    view === 'theme' ? '主题中心' : displayName(person) + '的资料'
  const currentSettingsTab=section&&settingTabs[section]
    ? (settingTabs[section].includes(subsection)?subsection:settingTabs[section][0])
    : (subsection||section||'')
  const settingsHeaderSwitch=view==='settings'&&!!section&&section!=='工作流'&&(currentSettingsTab==='世界书'||assistantSettingTabs.has(currentSettingsTab))
  const workflowPage=view==='settings'&&section==='工作流'
  const workflowAssistant=people.includes(workflowScope)?workflowScope:people.includes(person)?person:people[0]||''

  const nextSettingsAssistant=people.length>1?people[(people.indexOf(settingsPerson)+1)%people.length]:undefined
  const nextChatAssistant=people.length>1?people[(people.indexOf(person)+1)%people.length]:undefined
  const activeChatStyle=props.assistantAppearanceStyle??props.appearanceStyle
  const defaultAssistantSurface=!props.chatBackgroundUrl&&
    (!props.chatBackground||props.chatBackground==='theme')&&!Object.keys(props.assistantAppearanceStyle||{}).length
  const chatStationery=view==='chat'&&defaultAssistantSurface
  const paperScreen=view==='circle'?'circle':view==='phone'&&!phoneApp&&defaultAssistantSurface?'phone':undefined
  const flower=defaultFlower(view,section,defaultAssistantSurface,!!phoneApp,memoryTab,currentSettingsTab,props.vendorPageTitle)
  const phoneThemeStyle = {
    ...props.assistantAppearanceStyle,
    '--assistant-wallpaper': props.chatBackgroundUrl ? `url(${assetUrl(props.chatBackgroundUrl)})` : undefined,
  } as CSSProperties
  const assistantIconScope=view==='chat'||view==='phone'||view==='phone-call'||view==='album'||view==='memory-space'||view==='profile'
  return <AssistantIconsContext.Provider value={assistantIconScope?props.assistantIcons:undefined}><div className={'qj-preview'+(view==='chat'?' qj-preview-chat':view==='home'?' qj-preview-home':'')} data-chat-stationery={chatStationery||undefined} data-paper-screen={paperScreen} data-default-flower={flower} data-settings-surface={view==='settings'?(section?'detail':'index'):undefined} style={props.appearanceStyle}>
    <header className={'qj-topbar'+(view==='chat'?' qj-chat-topbar assistant-theme-scope':view==='home'?' qj-home-topbar':'')} style={view==='chat'?activeChatStyle:undefined}>
      {view==='chat' ? <button ref={drawerOpener} className="qj-icon" aria-label="打开侧边栏" aria-expanded={drawer} onClick={() => {setConversationMenu(null);setRename(null);setDrawer(true)}}><IconMenu size={18}/></button> :
        view!=='home'&&<button className="qj-icon" aria-label="返回" onClick={() => { handleBack() }}><IconBack size={18}/></button>}
      {view==='chat'
        ? <div className="qj-chat-identity"><button type="button" className="qj-avatar qj-profile-avatar" aria-label="查看当前助手资料" onClick={() => go('profile')}>{chatAvatar}</button><span className="qj-top-title qj-chat-title-line"><strong>{title}</strong>{props.showAssistantEmotion&&<AssistantEmotionBadge key={person} assistantId={person}/>}</span></div>
        : view==='home'
          ? <div className="qj-home-heading"><h1>栖间</h1><time dateTime={clock.getFullYear()+'-'+String(clock.getMonth()+1).padStart(2,'0')+'-'+String(clock.getDate()).padStart(2,'0')}>{clock.toLocaleDateString('zh-CN',{month:'long',day:'numeric',weekday:'long'})} · {windowMoment(clock).label}</time></div>
          : <div className="qj-top-title"><strong>{title}</strong></div>}
      {view==='chat'&&<button type="button" className="qj-icon qj-chat-phone" aria-label="打开小手机" title="小手机"
        onClick={()=>{stopSpeech();setSpeechStatus('');go('phone')}}><IconSmartphone size={18}/></button>}
      {nextChatAssistant&&(view==='chat'||view==='phone'||view==='phone-call'||view==='memory-space'||view==='album')&&
        <button type="button" className="qj-switch-assistant qj-action" aria-label="切换助手" title={'切换到'+displayName(nextChatAssistant)}
          onClick={()=>setPerson(nextChatAssistant)}><IconSwitch size={14}/><span>切换</span></button>}
      {settingsHeaderSwitch&&<button type="button" className="qj-switch-assistant qj-settings-switch-assistant qj-action" aria-label="切换助手"
        disabled={!nextSettingsAssistant} title={nextSettingsAssistant?'切换到'+displayName(nextSettingsAssistant):displayName(settingsPerson)}
        onClick={()=>{if(nextSettingsAssistant)setSettingsAssistant(nextSettingsAssistant)}}><IconSwitch size={14}/><span>{displayName(settingsPerson)}</span></button>}
      {view==='phone'&&phoneApp&&props.onSharePhoneWidget&&<button type="button" className="qj-phone-top-action qj-action" onClick={()=>{
        if(props.onSharePhoneWidget?.(person,phoneApp.id)){setSharedWidget({person,id:phoneApp.id});go('chat')}
        else setPhoneNotice('暂时无法发到对话，请重试。')
      }}><IconShare size={15}/>发到对话</button>}
      {view==='settings'&&section==='供应商与订阅'&&<div id="vendor-detail-top-actions" className="qj-vendor-top-actions"/>}
      {view==='chat'&&errorNotice&&<p className="qj-chat-error" role="alert">{errorNotice}</p>}
    </header>
    <div className="theme-decoration-top" aria-hidden="true"/>
    <main className={'qj-main'+(view==='chat'?' qj-chat-scroll assistant-theme-scope':'')+(rootSwipe?' qj-root-swipe':'')} style={view==='chat'?activeChatStyle:undefined} ref={mainRef} onScroll={event => {
      if (view !== 'chat') return
      const main = event.currentTarget
      const previous=lastScroll.current
      const viewport=main.clientHeight,height=main.scrollHeight,top=main.scrollTop
      // A scroll event caused by layout/clamping is not a user gesture.
      // Preserve the chosen anchor rather than toggling history/follow mode.
      if(previous.viewport!==viewport||previous.height!==height){
        settleChatLayout(main);return
      }
      captureScroll(main)
      if(top===previous.top)return
      const nearEnd=height-viewport-top<Math.min(48,viewport/4)
      if(nearEnd){
        if(!followLatest.current){followLatest.current=true;readingAnchor.current=null;setReadingHistory(null)}
      }else pauseChatFollow()
    }}>
      {view==='circle'&&<CompanionCircle key={JSON.stringify(data.assistants.slice(0,2).map(a=>a.id).sort())} assistants={data.assistants} userAvatar={props.userAvatar} reply={props.onCircleReply}/>}
      {view==='home'&&<WindowHome
        main={mainOwner} date={clock} onPin={pinWindow}
        windows={people.map(owner=>{
          const conversations=data.conversations[owner]||[]
          const recent=liveConversations(conversations)[0]?.item
          const stamp=recent?incomingStamp(recent.messages):''
          const summarize=(item:ConversationView)=>({id:item.id,title:item.title,excerpt:recentInteraction(item)})
          return {
            id:owner,name:displayName(owner),
            recent:recent&&summarize(recent),
            archived:conversations.filter(item=>item.archived).map(summarize),
            unread:Boolean(recent&&stamp&&readLetters[drawerConversationKey(owner,recent.id)]!==stamp),
          }
        })}
        onChat={(owner,id)=>{
          if(!id&&props.onCreateConversation){createAssistantChat(owner);return}
          openAssistantChat(owner,id)
        }}
        onProfile={owner=>{setPerson(owner);go('profile')}}
        onRename={props.onRenameConversation} onArchive={props.onArchiveConversation} onDelete={props.onDeleteConversation}
      />}
      {view === 'chat' && <div className="qj-chat assistant-theme-scope" ref={chatRef} data-background={props.chatBackground} data-bubble={props.bubbleStyle} style={{ fontSize: display.fontSize, backgroundImage:props.chatBackgroundUrl?`url(${assetUrl(props.chatBackgroundUrl)})`:undefined, ...(props.bubbleImageUrl?{"--qj-bubble-image":`url(${assetUrl(props.bubbleImageUrl)})`}:{}) } as CSSProperties}>
        <div className="qj-chat-date">{activeConversation?.title || '暂无会话'}</div>
        {historyStart > 0 && <button type="button" className="qj-history-more" onClick={loadOlderMessages}>加载更早消息</button>}
        {actualMessages.slice(historyStart).map((m,i)=>{
          const isPlayableVoice=(a:Attachment)=>a.type?.startsWith('audio/')&&Boolean(a.preview||a.dataUrl||a.assetId)
          const voiceBars=m.attachments?.filter(isPlayableVoice).map((a,j)=>
            <VoiceMessage key={a.assetId||j} transcript={a.voiceTranscript} src={assetUrl(a.preview||a.dataUrl||'/api/attachments/'+encodeURIComponent(a.assetId||''))}/>
          )||[]
          const hasVoice=voiceBars.length>0
          const text=cleanupMessageText(m.content||'')
          const showReasoning=Boolean(display.showReasoning&&m.reasoning)
          const voiceOnly=hasVoice&&!text&&!showReasoning&&!m.taskRunId
          return <div key={m.id||historyStart+i} className={'qj-message '+(selecting?'selecting ':'')+(m.role==='user'?'mine':'from')} onPointerDown={e=>{if(!m.id||selection?.scope===scope|| (e.target as HTMLElement).closest('button,input,textarea,summary'))return;cancelPress();pressStart.current={x:e.clientX,y:e.clientY};pressTimer.current=setTimeout(()=>{setMessageAction({scope,id:m.id!});pressTimer.current=null},500)}} onPointerMove={e=>{if(Math.hypot(e.clientX-pressStart.current.x,e.clientY-pressStart.current.y)>10)cancelPress()}} onPointerUp={cancelPress} onPointerCancel={cancelPress} onContextMenu={e=>{if(m.id){e.preventDefault();if(!selecting)setMessageAction({scope,id:m.id})}}}
            onClickCapture={event=>{
              if(!selecting||!m.id||(event.target as HTMLElement).closest('.qj-select-rail'))return
              event.preventDefault();event.stopPropagation();toggleSelected(m.id)
            }}>
            {selecting&&m.id&&<label className="qj-select-rail"><input type="checkbox" checked={selected.includes(m.id)}
              aria-label={'选择第 '+(historyStart+i+1)+' 条消息'} onChange={()=>toggleSelected(m.id!)}/></label>}{m.role!=='user'&&display.assistantAvatar&&<span className="qj-avatar">{avatar(person)}</span>}<div className="qj-message-content">{(display.time || (m.role === 'user' ? display.userName : display.assistantName)) && <div className="qj-message-meta">
          {m.role==='user' ? (display.userName && (props.userName||'我')) : (display.assistantName && displayName(person))} {display.time && formatMessageTime(m)}
        </div>}{m.role==='assistant'?(m.content||m.reasoning||hasVoice||!m.attachments?.length)?<div className={'qj-ai-bubble'+(voiceOnly?' qj-voice-only':'')}>{showReasoning&&m.reasoning&&<MessageReasoning key={scope+m.id} source={m.reasoning}
          onTranslate={m.id?props.onTranslateReasoning:undefined}/>}{m.taskRunId&&<details className="reasoning"><summary>定时任务</summary><div className="reasoning-body">{m.taskDetails||m.contextNote||'定时任务'}</div></details>}{text&&<RichText text={text} previewHtml/>}
          {hasVoice&&<div className="qj-bubble-voices">{voiceBars}</div>}
        </div>:null:hasVoice?<div className={'qj-ai-bubble qj-user-voice-bubble'+(voiceOnly?' qj-voice-only':'')}>
          {m.content&&<p className="qj-user-voice-text">{m.content}</p>}<div className="qj-bubble-voices">{voiceBars}</div>
        </div>:m.content?<p>{m.content}</p>:null}{m.attachments?.filter(a=>!isPlayableVoice(a)).map((a,j)=><div key={j} className="qj-message-attachment">{a.type==='application/x-qijian-widget'?<ChatWidget person={person} id={a.widgetId||a.assetId||''} onEvent={props.onPhoneWidgetEvent} expanded={sharedWidget?.person===person&&sharedWidget.id===(a.widgetId||a.assetId)}/>:a.type?.startsWith('image/')&&(a.preview||a.dataUrl||a.assetId)?<><img src={assetUrl(a.preview||a.dataUrl||'/api/attachments/'+encodeURIComponent(a.assetId||''))} alt={a.name}/><button type="button" aria-label="存入私人相册" onClick={()=>void saveChatPhoto(a,m,j)}><IconPhoto size={15}/> 存入相册</button></>:<span>{a.name}</span>}</div>)}
        {display.token&&m.usage&&<TokenUsageDetails usage={m.usage}/>}
        {m.id&&messageAction?.scope===scope&&messageAction.id===m.id&&!selecting&&
          <div className="qj-message-actions qj-message-icon-actions" role="group" aria-label="消息操作">
            {(props.onEditMessage||(m.role==='user'&&props.onEditAndResend))&&
              <button type="button" aria-label="编辑消息" title="编辑" onClick={()=>{
                setEmojiOpen(false);setToolsOpen(false);setBindingPanel(null);setTokensOpen(false)
                setMessageEdit({scope,id:m.id!,text:m.content,canResend:m.role==='user'});setMessageAction(null)
              }}><IconEdit size={16}/></button>}
            <button type="button" aria-label="多选消息" title="多选" onClick={()=>{
              setSelection({scope,ids:[m.id!]});setMessageAction(null)
            }}><IconCheck size={16}/></button>
            {m.role==='assistant'&&props.onSpeak&&m.content.trim()&&
              <button type="button" aria-label="播放语音" title="播放语音" onClick={()=>{
                setMessageAction(null);void speak(cleanupMessageText(m.content))
              }}><IconVolume size={16}/></button>}
            {props.onDeleteMessages&&<button type="button" className="is-danger" aria-label="删除消息" title="删除" onClick={()=>{
              setMessageAction(null);void confirmDeleteMessages([m.id!])
            }}><IconTrash size={16}/></button>}
            {m.role==='assistant'&&historyStart+i===actualMessages.length-1&&props.onRegenerateMessage&&
              <button type="button" aria-label="重新生成" title="重新生成" disabled={props.sending} onClick={()=>{
                setEmojiOpen(false);setToolsOpen(false);setBindingPanel(null);setTokensOpen(false)
                setMessageAction(null);void props.onRegenerateMessage?.(m.id!)
              }}><IconRefresh size={16}/></button>}
            <button type="button" aria-label="关闭操作" title="关闭" onClick={()=>setMessageAction(null)}><IconClose size={16}/></button>
          </div>}
        </div>{m.role==='user'&&display.userAvatar&&<span className="qj-avatar">{props.userAvatar?<img src={assetUrl(props.userAvatar)} alt=""/>:(props.userName||'我').slice(0,1)}</span>}</div>})}
        {showGeneration && <span className="qj-generation-status" role="status">
          <span className="qj-generation-dot" aria-hidden="true"/>{generationLabel}
        </span>}

      </div>}
      {view === 'phone' && <div className={'assistant-theme-scope phone-theme-scope'+(phoneApp?'':' phone-desktop-theme-scope')} data-background={props.chatBackground} data-bubble={props.bubbleStyle} style={phoneThemeStyle}>
        {phoneNotice&&<p role="alert" className="qj-phone-notice">{phoneNotice}</p>}
        <PhoneDesktop key={person} person={person} name={displayName(person)} avatar={avatar(person)} online={phoneOnline} selected={phoneApp} open={openPhoneApp} onSelect={setPhoneApp} onEvent={props.onPhoneWidgetEvent}/>
      </div>}
      {view === 'album' && <div className="assistant-theme-scope phone-theme-scope" data-background={props.chatBackground} style={phoneThemeStyle}><PhotoAlbum key={person} person={person}/></div>}
      {view==='phone-call'&&<div className="assistant-theme-scope phone-theme-scope phone-call-theme-scope" data-background={props.chatBackground} data-bubble={props.bubbleStyle} style={phoneThemeStyle}>
        <PhoneCallPage assistantId={person} name={displayName(person)} avatar={avatar(person)} canCall={!!props.onVoiceTurn}
          busy={!!phoneCalls.active} version={phoneCalls.version} activeId={phoneCalls.active?.id} onDial={()=>{phoneCalls.dial(person)}}/>
      </div>}
      {view === 'memory-space' && <div className="assistant-theme-scope phone-theme-scope memory-scene-theme-scope" data-background={props.chatBackground} data-bubble={props.bubbleStyle} style={phoneThemeStyle}>
        <Suspense fallback={<p role="status">正在加载记忆空间…</p>}>
          {props.renderMemorySpace?.(person,memoryTab)}
        </Suspense>
      </div>}
      {view === 'settings' && <div className="qj-page qj-settings-page">
        <Suspense fallback={<p role="status">正在加载设置…</p>}>{section ? <>
          {
            section === '安卓原生设置' ? props.renderSystem?.() :
            section === '工作流' ? <>
              {workflowPage&&workflowAssistant&&<div className="qj-workflow-actions" role="group" aria-label="工作流助手范围">
                <div className="workflow-assistant-strip">{people.map(id=><button type="button" key={id} aria-pressed={workflowAssistant===id}
                  title={displayName(id)} onClick={()=>setWorkflowScope(id)}><span>{displayName(id)}</span></button>)}</div>
                {currentSettingsTab==='工作流'&&props.renderWorkflow&&<button className="qj-workflow-create" aria-label="新建工作流" title="新建工作流" type="button"
                  onClick={()=>setWorkflowNew(count=>count+1)}><IconPlus size={16}/></button>}
              </div>}
              <SettingsContent section={section} selected={subsection} onSelect={setSubsection} render={tab=>tab==='自主生活'
                ? <ReservedAutonomy key={workflowAssistant} renderExisting={workflowAssistant&&props.renderSettings
                    ? ()=>props.renderSettings?.('自主生活',workflowAssistant):undefined}/>
                : props.renderWorkflow?.(workflowAssistant,workflowAssistant,workflowNew)}/>
            </> :
            section === '应用锁' ? <ReservedAppLock/> :
            <SettingsContent key={section} section={section} selected={subsection} onSelect={setSubsection} render={tab=>{
              if(tab==='供应商与订阅') return props.renderSettings?.('中转',person)
              if(tab==='世界书') return props.renderResource?.('world',settingsPerson)
              if(tab==='MCP') return props.renderResource?.('mcp')
              if(tab==='备份与恢复') return props.renderBackup?.()
              if(assistantSettingTabs.has(tab)) return <div key={tab+settingsPerson}>{props.renderSettings?.(tab,settingsPerson)}</div>
              if(tab==='聊天展示') return <ChatDisplaySettings compact/>
              if(tab==='工具调用') return <SettingsTools/>
              if(tab==='Token 用量') return <TokenUsageHistory records={tokenRows} assistantName={displayName}/>
              return props.renderSettings?.(tab,person)
            }}/>}

        </> : <>

          <nav className="qj-row-group" aria-label="设置目录">{settingItems.map(([name])=>{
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
    {view==='chat'&&messageEdit?.scope===scope&&actualMessages.some(message=>message.id===messageEdit.id)&&
      <MessageEditDialog key={messageEdit.id} initialText={messageEdit.text} style={activeChatStyle} busy={props.sending}
        onCancel={()=>setMessageEdit(null)}
        onSave={props.onEditMessage?text=>props.onEditMessage!(messageEdit.id,text):undefined}
        onResend={messageEdit.canResend&&props.onEditAndResend?text=>{void props.onEditAndResend!(messageEdit.id,text)}:undefined}/>}
    {view==='chat'&&selecting&&<div className="qj-select-bar assistant-theme-scope" style={activeChatStyle} aria-label="多选操作"><button type="button" disabled={!selected.length} onClick={()=>setPosterOpen(true)}><IconShare size={15}/>合并转发</button><button type="button" disabled={!selected.length} onClick={()=>void confirmDeleteMessages(selected,true)}><IconTrash size={15}/>删除</button><button type="button" onClick={()=>setSelection(null)}><IconClose size={15}/>关闭</button></div>}
    {view==='chat'&&posterOpen&&<ChatPoster theme={activeChatStyle} messages={actualMessages.filter(m=>m.id&&selected.includes(m.id))} assistantName={displayName(person)} userName={props.userName||'我'} onClose={()=>setPosterOpen(false)}/>}
    {view === 'chat' && modelOpen && <Suspense fallback={<div className="qj-tool-tray assistant-theme-scope" style={activeChatStyle} role="status">正在加载模型…</div>}><div className="qj-picker-scope assistant-theme-scope" style={activeChatStyle}>{props.renderModelPicker?.(()=>setModelOpen(false))}</div></Suspense>}
    {view === 'chat' && bindingPanel && <div className="qj-tool-tray qj-binding-tray assistant-theme-scope" style={activeChatStyle} role="dialog" aria-label={bindingPanel==='world'?'世界书':'MCP'}><header><strong>{bindingPanel==='world'?'世界书':'MCP'}</strong><button type="button" className="qj-icon" aria-label="关闭" onClick={()=>setBindingPanel(null)}><IconClose size={18}/></button></header><small>当前助手：{displayName(person)}</small>{props.renderBinding?.(bindingPanel)}</div>}
    {view === 'chat' && props.pending && <div className="qj-attachment-list assistant-theme-scope" style={activeChatStyle} aria-label="待发送消息"><span>{props.pending.status==='needs_review'?'等待确认':'待发送'}：{props.pending.text||'附件'}{props.pending.attachments?.map(a=>' · '+(a.name||'附件')).join('')}<button onClick={()=>setPendingEdit({scope,text:props.pending?.text||''})}>编辑</button><button onClick={()=>{setPendingEdit(null);props.onCancelPending?.()}}>撤回</button>{props.pending.status==='needs_review'&&<button disabled={props.sending} onClick={props.onConfirmPending}>发送</button>}</span></div>}
    {view === 'chat' && props.pending && pendingEdit?.scope===scope && <div className="qj-pending-edit assistant-theme-scope" style={activeChatStyle}><ExpandableTextarea aria-label="编辑待发送消息" value={pendingEdit.text} onChange={e=>setPendingEdit({scope,text:e.target.value})}/><button onClick={()=>{if(props.onEditPending?.(pendingEdit.text))setPendingEdit(null)}} disabled={!pendingEdit.text.trim()&&!props.pending.attachments?.length}>保存</button><button onClick={()=>setPendingEdit(null)}>取消</button></div>}
    {view === 'chat' && attachments.length>0 && <div className="qj-attachment-list assistant-theme-scope" style={activeChatStyle} aria-label="待发送附件">{attachments.map((a,i)=><span key={i}>{a.name}<button type="button" aria-label={'移除 '+a.name} onClick={()=>setAttachments(old=>old.filter((_,j)=>i!==j))}><IconClose size={16}/></button></span>)}</div>}
    {view === 'chat' && albumNotice?.scope===scope && <p className="qj-album-notice assistant-theme-scope" style={activeChatStyle} role="status">{albumNotice.text}<button type="button" aria-label="关闭提示" onClick={()=>setAlbumNotice(undefined)}><IconClose size={13}/></button></p>}
    <input ref={imagePicker} hidden type="file" accept="image/*" multiple onChange={e=>void addFiles(e.target.files)}/>
    <input ref={filePicker} hidden type="file" multiple onChange={e=>void addFiles(e.target.files)}/>
    <input ref={cameraPicker} hidden type="file" accept="image/*" capture="environment" onChange={e=>void addFiles(e.target.files)}/>
    {view==='chat'&&selection?.scope!==scope&&voiceScope===scope&&activeConversation?.id&&props.onSendVoice&&<ComposerVoiceRecorder key={scope}
      onClose={()=>setVoiceScope(null)} sending={props.sending}
      onSend={file=>props.onSendVoice!(person,activeConversation.id,file,'')}
      onTranscribe={props.onTranscribeVoice?(file,signal)=>props.onTranscribeVoice!(person,file,signal):undefined}
      onUse={text=>{props.onDraftChange?.([draft,text].filter(Boolean).join('\n'));setVoiceScope(null);requestAnimationFrame(()=>composeRef.current?.focus())}}/>}
    {view==='chat'&&readingThisHistory&&<div className="qj-latest-row assistant-theme-scope" style={activeChatStyle}><button type="button" className="qj-action" aria-label="回到最新" title="回到最新" onClick={jumpToLatest}><IconArrowBottom size={16}/></button></div>}
    {view==='chat'&&emojiOpen&&selection?.scope!==scope&&voiceScope!==scope&&<div ref={emojiTray} className="qj-tool-tray qj-emoji-tray assistant-theme-scope" style={activeChatStyle} role="dialog" aria-label="选择表情"><EmojiPicker onClose={()=>setEmojiOpen(false)} onEmoji={emoji=>{const field=composeRef.current,start=field?.selectionStart??draft.length,end=field?.selectionEnd??start;props.onDraftChange?.(draft.slice(0,start)+emoji+draft.slice(end));requestAnimationFrame(()=>{field?.setSelectionRange(start+emoji.length,start+emoji.length)})}} onSticker={url=>{const type=url.startsWith('data:image/')?(url.slice(5,url.indexOf(';'))||'image/webp'):/\.png(?:\?|$)/i.test(url)?'image/png':/\.jpe?g(?:\?|$)/i.test(url)?'image/jpeg':/\.gif(?:\?|$)/i.test(url)?'image/gif':'image/webp';setAttachments(old=>[...old,{name:'图片表情',type,size:Math.max(1,Math.round(url.length*.75)),dataUrl:url,preview:url}].slice(0,8));setEmojiOpen(false)}}/></div>}
    {view === 'chat' && selection?.scope!==scope && voiceScope!==scope && <div className="qj-composer assistant-theme-scope" style={activeChatStyle}><div className="qj-compose-box">
      <ExpandableTextarea key={scope} textareaRef={composeRef} className="qj-compose-input" value={draft} onChange={e=>props.onDraftChange?.(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();void submit()}}} placeholder="输入消息…" rows={1} aria-label="输入消息"/>
      <div className="qj-compose-actions">
        {props.renderModelPicker&&<button type="button" className="qj-compose-model" aria-label="选择模型" onClick={()=>{setToolsOpen(false);setBindingPanel(null);setEmojiOpen(false);setTokensOpen(false);setModelOpen(true)}}><IconGrid size={15}/><span>{props.modelLabel||'选择模型'}</span></button>}
        <div className="qj-compose-spacer"/>
        <button ref={emojiButton} type="button" className="qj-icon" aria-label="表情" aria-expanded={emojiOpen} onClick={()=>{setToolsOpen(false);setBindingPanel(null);setVoiceScope(null);setTokensOpen(false);setEmojiOpen(v=>!v)}}><IconEmoji size={19}/></button>
        {props.onSendVoice&&activeConversation?.id&&<button type="button" className="qj-icon" aria-label="语音输入" onClick={()=>{setToolsOpen(false);setBindingPanel(null);setEmojiOpen(false);setVoiceScope(scope)}}><IconMic size={19}/></button>}
        <button type="button" className="qj-icon" aria-label="聊天工具" aria-expanded={toolsOpen} onClick={()=>{setBindingPanel(null);setVoiceScope(null);setEmojiOpen(false);setTokensOpen(false);setToolsOpen(v=>!v)}}><IconPlus size={18}/></button>
        {props.sending&&!draft.trim()&&!attachments.length?<button type="button" className="qj-send" aria-label="停止生成" onClick={props.onStop}><IconStop size={16}/></button>:<button type="button" className="qj-send" aria-label="发送" disabled={(!draft.trim()&&!attachments.length)||readingFiles} onClick={()=>void submit()}><IconSend size={17}/></button>}
      </div></div></div>}
    {view === 'chat' && speechStatus && <div className="qj-chat-speech-status assistant-theme-scope" style={activeChatStyle} role="status">{speechStatus}{speechPlayer.current&&<button type="button" onClick={()=>{stopSpeech();setSpeechStatus('')}}>停止播放</button>}</div>}
    {(rootIndex>=0&&!phoneApp&&!(view==='phone'&&phoneReturn.current==='chat')||view==='theme'||view==='profile')&&
      <nav className="qj-bottom" aria-label="主要导航">
        {rootPages.map(([destination,label])=><button key={destination} data-destination={destination} type="button" aria-label={label} title={label}
          aria-current={view===destination||view==='theme'&&destination==='settings'?'page':undefined}
          onClick={()=>go(destination)}><span className="qj-nav-dot" aria-hidden="true"/><span className="qj-nav-label">{label}</span></button>)}
      </nav>}
    {view==='chat'&&(toolsOpen||bindingPanel)&&<button className="qj-chat-scrim" aria-label="关闭聊天工具" onClick={()=>{setToolsOpen(false);setBindingPanel(null)}}/>}
    {phoneCalls.active&&props.onVoiceTurn&&((call)=><PhoneCallOverlay key={call.id} call={call}
      name={displayName(call.assistantId)} avatar={avatar(call.assistantId)} now={phoneCalls.now}
      theme={call.assistantId===person?props.assistantAppearanceStyle:undefined}
      onAccept={()=>phoneCalls.accept(call.id)} onClose={()=>{phoneCalls.dismiss()}}
      onConnected={()=>phoneCalls.change(call.id,'connected')} onStopped={message=>phoneCalls.fail(call.id,message)}
      onTurn={(file,signal)=>props.onVoiceTurn!(call.assistantId,call.conversationId,file,signal)}/>)(phoneCalls.active)}
    {!phoneCalls.active&&phoneCalls.notice&&<div className="phone-call-notice" role="status">{phoneCalls.notice}<button type="button" aria-label="关闭通话提示" onClick={phoneCalls.clearNotice}><IconClose size={14}/></button></div>}
    {view==='chat'&&tokensOpen&&<><button type="button" className="qj-chat-scrim" aria-label="收起 Token 明细" onClick={()=>setTokensOpen(false)}/><section className="qj-tool-tray qj-turn-tokens assistant-theme-scope" style={activeChatStyle} role="dialog" aria-label="最近 10 条 Token 用量">
      <header><strong>最近 10 条 Token 用量</strong><button type="button" className="qj-icon" aria-label="关闭 Token 明细" onClick={()=>setTokensOpen(false)}><IconClose size={16}/></button></header>
      <TokenUsageList records={tokenRows.slice(0,RECENT_TOKEN_LIMIT)}/>
    </section></>}
    {view==='chat'&&toolsOpen && <div className="qj-tool-tray qj-tools-panel assistant-theme-scope" style={activeChatStyle} role="dialog" aria-label="聊天工具"><header className="qj-tools-row"><strong>聊天工具</strong><button type="button" className="qj-icon qj-tools-token" aria-label="Token 明细" onClick={()=>{setToolsOpen(false);setTokensOpen(true)}}><IconSettings size={17}/></button><label className="tray-switch-row"><span>工具调用</span><input className="tray-switch" type="checkbox" aria-label="工具调用总开关" checked={display.toolsEnabled} onChange={e=>saveChatDisplay({...display,toolsEnabled:e.target.checked})}/></label></header><div className="qj-attachment-actions">
      <button type="button" aria-expanded={imageChoices} onClick={()=>setImageChoices(value=>!value)}><IconPhoto size={19}/><span>图片</span></button>
      <button type="button" onClick={()=>{setToolsOpen(false);filePicker.current?.click()}}><IconFile size={19}/><span>文件</span></button>
      {props.renderBinding&&<><button type="button" onClick={()=>{setToolsOpen(false);setBindingPanel('world')}}><IconBook size={19}/><span>世界书</span></button><button type="button" onClick={()=>{setToolsOpen(false);setBindingPanel('mcp')}}><IconPlug size={19}/><span>MCP</span></button></>}
    </div>{imageChoices&&<div className="qj-image-choices" role="group" aria-label="图片来源">
      <button type="button" onClick={()=>{setToolsOpen(false);imagePicker.current?.click()}}><IconPhoto size={16}/>相册</button>
      <button type="button" onClick={()=>{setToolsOpen(false);cameraPicker.current?.click()}}><IconVideo size={16}/>拍照</button>
    </div>}</div>}
    {view==='chat'&&drawer && <div className="qj-drawer-layer">
      <button type="button" className="qj-scrim" tabIndex={-1} aria-label="关闭菜单" onClick={()=>closeDrawer(true)}/>
      <aside className="qj-drawer" ref={drawerPanel} role="dialog" aria-modal="true" aria-label="助手会话" tabIndex={-1}>
        <div className={'qj-drawer-groups'+(people.length===2?' split':'')}>
          {people.map(p=>{
            const items=data.conversations[p]||[]
            const pins=drawerPins[p]||[]
            const live=liveConversations(items,pins)
            const archived=items.filter(item=>item.archived)
            return <section key={p} className={'qj-drawer-group'+(p===person?' selected':'')}>
              <div className="qj-drawer-group-head">
                <h2 className="qj-drawer-assistant">
                  <span className="qj-drawer-avatar">{avatar(p)}</span><span className="qj-drawer-assistant-name">{displayName(p)}</span>
                  <small className="qj-drawer-count" aria-label={live.length+' 个聊天窗口'}>{live.length} 个</small>
                </h2>
                {props.onCreateConversation&&<button type="button" className="qj-drawer-create" aria-label={displayName(p)+'：新建会话'} title="新建会话" onClick={()=>createAssistantChat(p)}><IconPlus size={15}/></button>}
              </div>
              <div className="qj-conversation-list">
                {live.length===0&&<p className="qj-drawer-empty">还没有会话</p>}
                {live.map(({item,at})=>{
                  const key=drawerConversationKey(p,item.id)
                  const current=p===person&&activeConversation?.id===item.id
                  const pinned=pins.includes(item.id)
                  const menuOpen=conversationMenu===key
                  return <div className="qj-conversation-row" key={item.id}>
                    <button type="button" className={'qj-drawer-conv'+(current?' selected':'')} aria-current={current?'page':undefined} onClick={()=>openAssistantChat(p,item.id)}>
                      <span className="qj-drawer-conv-title">{item.title}</span>
                      {pinned&&<span className="qj-drawer-pin" role="img" aria-label="已置顶" title="已置顶"><IconPin size={12}/></span>}
                      {at?<time dateTime={at} title={formatMessageTime({at})}>{drawerTime(at,clock)}</time>:<small aria-label="无活跃时间">—</small>}
                    </button>
                    <div className="qj-conversation-actions" data-qj-conversation-menu={key}>
                      <button type="button" className="qj-conversation-more" aria-label={'会话操作 '+item.title} aria-expanded={menuOpen}
                        onClick={()=>setConversationMenu(old=>old===key?null:key)}><IconMore size={15}/></button>
                      {menuOpen&&<div className="qj-conversation-menu" role="group" aria-label={'会话操作 '+item.title}>
                        <button type="button" aria-label={pinned?'取消置顶':'置顶'} title={pinned?'取消置顶':'置顶'} aria-pressed={pinned} onClick={()=>{toggleDrawerPin(p,item.id);setConversationMenu(null)}}>{pinned?<IconPinOff size={16}/>:<IconPin size={16}/>}</button>
                        {props.onRenameConversation&&<button type="button" aria-label="重命名" title="重命名" onClick={()=>{setConversationMenu(null);setRename({assistantId:p,id:item.id,title:item.title})}}><IconEdit size={16}/></button>}
                        {props.onArchiveConversation&&<button type="button" aria-label="归档" title="归档" onClick={()=>{setConversationMenu(null);props.onArchiveConversation?.(item.id,true,p)}}><IconArchive size={16}/></button>}
                        {props.onDeleteConversation&&<button type="button" className="is-danger" aria-label="删除" title="删除" onClick={()=>{setConversationMenu(null);void props.onDeleteConversation?.(item.id,p)}}><IconClose size={16}/></button>}
                      </div>}
                    </div>
                    {rename?.assistantId===p&&rename.id===item.id&&<form className="qj-conversation-rename" onSubmit={event=>{
                      event.preventDefault()
                      if(!rename.title.trim())return
                      props.onRenameConversation?.(item.id,rename.title.trim(),p);setRename(null)
                    }}><input aria-label="会话名称" autoFocus value={rename.title} onChange={e=>setRename({...rename,title:e.target.value})}/><button type="submit" disabled={!rename.title.trim()}>保存</button><button type="button" onClick={()=>setRename(null)}>取消</button></form>}
                  </div>
                })}
                {archived.length>0&&<details className="qj-archived">
                  <summary>已归档</summary>
                  {archived.map(item=><div className="qj-conversation-row" key={item.id}>
                    <span className="qj-drawer-archived-title">{item.title}</span>
                    {props.onArchiveConversation&&<button type="button" className="qj-conversation-action" aria-label={'恢复 '+item.title} onClick={()=>props.onArchiveConversation?.(item.id,false,p)}>恢复</button>}
                  </div>)}
                </details>}
              </div>
            </section>
          })}
        </div>
        <footer className="qj-drawer-footer">
          <button type="button" className="qj-drawer-settings" onClick={()=>{closeDrawer();go('settings')}}><IconSettings size={16}/><span>设置</span></button>
        </footer>
      </aside>
    </div>}

  </div></AssistantIconsContext.Provider>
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
  return <>{tabs.length>1&&<nav ref={tabsRef} className="qj-settings-tabs" data-settings-section={section} role="tablist" aria-label={section+'分类'}>{tabs.map((tab,index)=><button key={tab} type="button" role="tab" aria-selected={tab===current} tabIndex={tab===current?0:-1} className={tab===current?'active':''} onKeyDown={event=>move(event,index)} onClick={()=>onSelect(tab)}>{tab}</button>)}</nav>}<div key={current}><Suspense fallback={<p role="status">正在加载设置…</p>}>{render(current)}</Suspense></div></>
}
