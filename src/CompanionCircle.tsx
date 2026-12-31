import {FrozenChatPage,type FrozenPageData} from './FrozenChatPage'
import {FishRoundStatus} from './GameHouse'
import {fishRoundToken,recordFishMessage} from './fishpond.mjs'
import {avatarFrameProps,type AvatarFrameTheme} from './ThemeAvatarFrames'
import {circleConversationId,readCircleRows} from './circleHistory.mjs'
import {currentGroupChat,groupChatHydrated,largeChatGroupWarmupError,saveGroupChat,GROUP_CHAT_EVENT,frozenGroupCount,hasFrozenGroupMessage,readFrozenGroupPage,warmupLargeChats} from './largeChatStore.mjs'
import {messageVersionCount,messageVersionIndex,switchMessageVersion,withNewMessageVersion} from './messageVersions.mjs'
import {MessageBubbleMenu,type BubbleMenuItem} from './MessageBubbleMenu'
import {IconCopy,IconEdit,IconFile,IconList,IconQuote,IconRefresh,IconStar,IconStop,IconTrash} from './icons'
import {makeQuote,planFavoriteCards,type ChatQuote} from './chatQuote.mjs'
import {saveUserFavorite} from './sugarJar.mjs'
import {getChatDraft,setChatDraft} from './chatDrafts.mjs'
import {RichText} from './RichText'
import {SugarJarScopeContext} from './sugarJarContext'
import {MessageEditDialog} from './MessageEditDialog'
import {ChatPoster} from './ChatPoster'
import {ChatDraftAttachment} from './ChatDraftAttachment'
import {writeClipboardText} from './nativeSystem.mjs'
import {addAlbumPhoto,ALBUM_LIMIT} from './albumStore.mjs'
import {localDayKey} from './timeContext.mjs'
import {cleanupMessageText} from './messageCleanup.mjs'
import {TagletMessageText} from './TagletCards'
import {applyTagletResolution,stripTagletCards,type TagletResolution,type TagletResolutions} from './tagletCards.mjs'
import {MessageToolTrace} from './MessageToolTrace'
import {callsForReply,useToolCalls} from './toolCalls'
import {ChatPhotoViewer,type ChatPhotoView} from './ChatPhotoViewer'
import {ChatWaitingIndicator} from './ChatWaitingIndicator'
import {useEffect,useId,useLayoutEffect,useMemo,useRef,useState,Fragment} from 'react'
import {ExpandableTextarea} from './ExpandableTextarea'
import {IconArrowBottom,IconBack,IconCheck,IconClose,IconEmoji,IconMic,IconCamera,IconChevronRight,IconMore,IconSearch,IconPhoto,IconSend,IconShare} from './icons'
import {ChatNotebookButton} from './ChatNotebook'
import {EmojiPicker} from './EmojiPicker'
import {groupStickerParts} from './chatStickerDisplay.mjs'
import {stickerAttachment} from './imageStickers'
import {persistChatMedia,readChatAttachment} from './chatAttachment'
import {circleAttachments,type CircleAttachment} from './circleAttachments.mjs'
import {assetIdsOfMessages} from './attachmentRefs.mjs'
import {loadCircleQueue,saveCircleQueue,enqueueCircleJob,recoverCircleQueue,takeCircleBatch,patchCircleJobs,removeCircleJobs,persistCircleBatchForDispatch,type CircleQueueJob} from './circleQueue.mjs'
import {CONTINUOUS_BATCH_MS} from './pendingSend.mjs'
import {createStreamPainter} from './chatStream.mjs'
import {MessageReasoning} from './MessageReasoning'
import {reasoningDurationLabel} from './messagePresentation.mjs'
import {VoiceMessage} from './VoiceMessage'
import {resolveUserVoiceTranscript} from './voiceRecognitionFallback.mjs'
import {localHandle,localAttachmentUrl} from './localBackend.mjs'
import {ComposerVoiceRecorder} from './ComposerVoiceRecorder'
import {observeComposerSize} from './composerSizing'
import {useChatComposerIme} from './useChatComposerIme'
import {useChatBottomFollow} from './useChatBottomFollow'
import {pushBackHandler} from './backStack.mjs'
import {circleMentionAt,circleMentions,circleReplyPrefs,circleReplyTargets,circleMentionFollowUps} from './circleReplyModes.mjs'
import {circleReplyHint} from './circleReply.mjs'
import {PaperFooterPrint,PaperHeaderPrint} from './PaperHeaderPrint'
import {confirmDialog} from './uiDialog'
import {recordUserNotice} from './safeMode.mjs'
import {centralWriteError} from './centralWriteGate.mjs'
import {assetUrl,isLocalMode} from './apiBase.mjs'
import {circleDay} from './circleDates.mjs'
import './CompanionCircle.css'
import {sentinelEventFromUserText} from './autonomyLife.mjs'
import {relievePulse} from './autonomyPulse.mjs'
import {recordCircleReplyEmotion} from './emotionStore.mjs'

// Keep standalone pictographs visually attached to the sender, not to an empty stitched bubble.
const emojiOnly=/^@?\s*(?:(?:[#*0-9]\uFE0F?\u20E3|\p{Extended_Pictographic}|\p{Regional_Indicator})(?:[\uFE0E\uFE0F]|\p{Emoji_Modifier}|[\u{E0020}-\u{E007F}])*[\s\u200D]*)+$/u

type Member={id:string;name:string;avatar?:string}
export type CircleMessage={id:string;at:string;authorId:string|null;authorName:string;text:string;attachments?:CircleAttachment[];reasoning?:string;reasoningMs?:number;incomplete?:boolean;stickerId?:string;imageId?:string;tagletChoices?:TagletResolutions;quote?:ChatQuote;versions?:Record<string,unknown>[];versionIndex?:number}
export type CircleReplyResult={text:string;reasoning?:string;reasoningMs?:number;incomplete?:boolean;attachments?:CircleAttachment[];warnings?:string[]}
export type CircleReply=(target:string,history:CircleMessage[],signal:AbortSignal,binding:{conversationId:string;messageId:string},options?:{onDelta?:(delta:{text:string;reasoning:string})=>void;continuePrefix?:string;batchIds?:string[]})=>Promise<CircleReplyResult>
type DraftAttachment=CircleAttachment&{dataUrl?:string;preview?:string}
type LiveReply={member:Member;messageId:string;text:string;reasoning:string}
const id=()=>globalThis.crypto?.randomUUID?.()||Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)
const iso=()=>new Date().toISOString()
const dateTime=(at:string)=>new Date(at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})
const chatMediaPath=(id:string)=>'/api/attachments/'+id
const isMessage=(x:CircleMessage)=>typeof x.at==='string'&&typeof x.text==='string'&&typeof x.authorName==='string'&&(x.authorId===null||typeof x.authorId==='string')

function Face({member,theme,mine=false,round=true}:{member:Member;theme?:AvatarFrameTheme;mine?:boolean;round?:boolean}){
  return <span className="qj-circle-face" aria-hidden="true" {...avatarFrameProps(theme,member.name,mine,round,member.id)}>{member.avatar?<img src={assetUrl(member.avatar)} alt=""/>:Array.from(member.name)[0]||'·'}</span>
}

const replyModes=[
  {id:'turn',title:'轮流接话',description:'每条消息一位回复'},
  {id:'sequence',title:'两位依次',description:'第二位能接着第一位说'},
  {id:'mention',title:'仅 @点名',description:'没点名就不抢话'},
] as const
type Tray='modes'|'emoji'|'voice'|'notebook'
function chatTime(at:string){
  const timestamp=new Date(at)
  return (circleDay(timestamp)===circleDay()?'今天 '+timestamp.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}):dateTime(at))
}

export function CompanionCircle({assistants,avatarFrameTheme,avatarFrameRound=true,userAvatar,userName,reply,showToolCalls=true,showReasoning=true,showReasoningDuration=true,autoTranslateReasoning=false,onTranslateReasoning,streamOutput=true,chatOpen,queueReady=true,jumpRequest,onJumpConsumed,onBack,onOpenSearch,onCloseSearch,transcribe,libraryStickerSources,worldbookStickerSources}:{
  assistants:Member[];avatarFrameTheme?:AvatarFrameTheme;avatarFrameRound?:boolean;userAvatar?:string;userName?:string;reply?:CircleReply;showToolCalls?:boolean;showReasoning?:boolean;showReasoningDuration?:boolean;autoTranslateReasoning?:boolean;onTranslateReasoning?:(text:string)=>Promise<string>;streamOutput?:boolean;chatOpen:boolean;queueReady?:boolean;jumpRequest?:{id:string;nonce:number}|null;onJumpConsumed?:()=>void;onBack:()=>void;onOpenSearch?:()=>void;onCloseSearch?:()=>void
  libraryStickerSources?:ReadonlySet<string>;worldbookStickerSources?:ReadonlyMap<string,ReadonlySet<string>>
  transcribe?:(file:File,signal:AbortSignal)=>Promise<string>
}){
  // 群聊专库损坏被隔离时打开即明示（空历史不是真空，保存会被拒绝
  // 不覆盖损坏原文）；预热未完成时保存路径会再查并明示。
  const [groupError,setGroupError]=useState(()=>{const error=largeChatGroupWarmupError();return error instanceof Error?error.message:''})
  const members=assistants.slice(0,2)
  const authorStickerSources=useMemo(()=>{
    const scoped=new Map<string,Set<string>>()
    for(const author of assistants.slice(0,2)){
      scoped.set(author.id,new Set([...(libraryStickerSources||[]),...(worldbookStickerSources?.get(author.id)||[])]))
    }
    return scoped
  },[assistants,libraryStickerSources,worldbookStickerSources])
  const groupKey=JSON.stringify(members.map(member=>member.id).sort())
  // 群聊已并入聊天专库：id 原样保留、与成员解耦，换成员不换 id。
  const toolConversationId=circleConversationId(members)
  const toolCalls=useToolCalls(chatOpen?toolConversationId:'')
  const legacyGroupKey=currentGroupChat()?.legacyGroupKey||groupKey
  const [prefs,setPrefs]=useState(()=>{
    const stored=currentGroupChat()?.replyPrefs
    if(stored)return circleReplyPrefs(stored,members)
    try{return circleReplyPrefs(JSON.parse(localStorage.getItem('ai-home.companionCircle.reply.v1.'+groupKey)||'null'),members)}
    catch{return circleReplyPrefs(null,members)}
  })
  const prefsRef=useRef(prefs);prefsRef.current=prefs
  const [history,setHistory]=useState<CircleMessage[]>(()=>
    (readCircleRows(members).rows as CircleMessage[]).filter(row=>row&&typeof row.id==='string'&&isMessage(row)))
  const historyRef=useRef(history);historyRef.current=history
  // 群聊落盘是异步 IDB 写：跟踪最近一次落盘结果，排队任务的
  // 落盘/撤下都等它确认，避免「任务已落盘、消息没落盘」恢复时
  // 任务被当孤儿丢弃，或「回复没落盘、任务已撤」刷新后回复消失。
  const groupPersistRef=useRef<Promise<boolean>>(Promise.resolve(true))
  function persistGroup(rows:CircleMessage[],nextPrefs=prefsRef.current,baseRows:CircleMessage[]=rows){
    // baseRows=本次编辑前的行集：落盘时并发旁路追加的行并回不丢，
    // 本次删除的行照删。保存失败明示真实原因（损坏/写闸不吞）。
    const pending=saveGroupChat({id:toolConversationId,legacyGroupKey,
      memberIds:members.map(member=>member.id),replyPrefs:nextPrefs,messages:rows},{baseMessages:baseRows})
      .then(()=>true)
      .catch((error:unknown)=>{setGroupError('群聊记录未能保存：'+(error instanceof Error?error.message:'这台设备未能保存群聊记录')+'；原有记录没有更改。');return false})
    groupPersistRef.current=pending
    return pending
  }
  function saveHistory(transform:(before:CircleMessage[])=>CircleMessage[]){
    if(centralWriteError(localStorage)){
      setGroupError('备份恢复未结束，群聊记录暂不能保存以免拼代；请先在备份中心重新完成恢复或确认放弃。')
      return false
    }
    try{
      const before=historyRef.current
      const next=transform(before)
      historyRef.current=next;setHistory(next);persistGroup(next,prefsRef.current,before)
      return true
    }catch{setGroupError('这台设备未能保存内容，原有记录没有更改。');return false}
  }
  // 查岗趣味行等旁路追加进专库后，打开着的群聊同步新行。
  useEffect(()=>{
    // 常驻挂载（审计3衍生）：群页没打开时旁路追加/专库水合也同步，
    // 打开时看到的是真实历史，队列恢复不靠打开群页才触发。
    const onGroup=()=>{
      const rows=currentGroupChat()?.messages as CircleMessage[]|undefined
      if(rows&&rows!==historyRef.current){
        const byId=new Map(rows.map(row=>[row.id,row]))
        for(const row of historyRef.current)if(!byId.has(row.id))byId.set(row.id,row)
        const merged=[...byId.values()]
        historyRef.current=merged;setHistory(merged)
      }
    }
    window.addEventListener(GROUP_CHAT_EVENT,onGroup)
    return ()=>window.removeEventListener(GROUP_CHAT_EVENT,onGroup)
  },[])
  function savePrefs(next:typeof prefs){
    setPrefs(next);prefsRef.current=next
    if(centralWriteError(localStorage)){
      setGroupError('备份恢复未结束，回复设置只在本次使用中生效，未落盘。')
      return
    }
    persistGroup(historyRef.current,next)
  }
  // 群聊草稿落盘（与私聊同一 chatDrafts 存储），刷新/重进不丢。
  const draftScope=toolConversationId
  const [groupDraft,setGroupDraftState]=useState(()=>getChatDraft(draftScope))
  const setGroupDraft=(value:string|((old:string)=>string))=>{
    setGroupDraftState(old=>{
      const next=typeof value==='function'?(value as (old:string)=>string)(old):value
      if(next!==old)setChatDraft(draftScope,next)
      return next
    })
  }
  const [pendingQuote,setPendingQuote]=useState<ChatQuote|null>(null)
  const [actionSelectedText,setActionSelectedText]=useState<string|undefined>(undefined)
  const [mentionCaret,setMentionCaret]=useState<number|null>(null)
  const dismissedMention=useRef<number|null>(null)
  const [mentionIndex,setMentionIndex]=useState(0)
  const mentionListId=useId()
  const [chatPhoto,setChatPhoto]=useState<ChatPhotoView|null>(null)
  useEffect(()=>{if(!chatOpen)setChatPhoto(null)},[chatOpen])
  const [groupAttachments,setGroupAttachments]=useState<DraftAttachment[]>([])
  const [readingMedia,setReadingMedia]=useState(false)
  const [tray,setTray]=useState<Tray|null>(null)
  const [following,setFollowing]=useState(true)
  const [live,setLive]=useState<LiveReply|null>(null)
  const liveRef=useRef<LiveReply|null>(null)
  const liveCalls=showToolCalls&&live?callsForReply(toolCalls,toolConversationId,live.member.id,live.messageId,live.messageId):[]
  const [busy,setBusy]=useState(false)
  const request=useRef<AbortController|null>(null)
  const log=useRef<HTMLDivElement>(null)
  const entries=useRef<HTMLDivElement>(null)
  const field=useRef<HTMLTextAreaElement>(null)
  const imagePicker=useRef<HTMLInputElement>(null)
  const cameraPicker=useRef<HTMLInputElement>(null)
  const filePicker=useRef<HTMLInputElement>(null)
  const fileRead=useRef<AbortController|null>(null)
  const trayFocus=useRef<HTMLButtonElement>(null)
  const notebookHost=useRef<HTMLDivElement>(null)
  const sendGesture=useRef(false)
  const activeChat=useRef(chatOpen)
  useLayoutEffect(()=>{activeChat.current=chatOpen;return ()=>{activeChat.current=false}},[chatOpen,groupKey])
  const ime=useChatComposerIme(field,setGroupDraft,`${groupKey}:${chatOpen}:${tray==='voice'}`)
  const mention=chatOpen&&!tray&&!ime.active&&mentionCaret!==null?circleMentionAt(groupDraft,mentionCaret):null
  const mentionMatches=mention?circleMentions(members).filter(row=>row.alias.toLowerCase().startsWith(mention.query.toLowerCase())):[]
  const mentionOpen=mentionMatches.length>0
  const selectedMention=Math.min(mentionIndex,mentionMatches.length-1)
  function syncMention(input:HTMLTextAreaElement){
    if(input!==field.current||input.selectionStart!==input.selectionEnd){setMentionCaret(null);return}
    if(dismissedMention.current!==input.selectionStart)setMentionCaret(input.selectionStart)
  }
  function chooseMention(alias:string){
    if(!mention||mentionCaret===null)return
    const input=field.current
    const selected='@'+alias+' '
    const existing=groupDraft.slice(mention.start+1,mention.end)
    const after=groupDraft.slice(alias.startsWith(existing)?mention.end:mentionCaret).replace(/^ /,'')
    const next=groupDraft.slice(0,mention.start)+selected+after
    setGroupDraft(next);setMentionCaret(null)
    requestAnimationFrame(()=>{
      if(!input||field.current!==input)return
      input.focus({preventScroll:true});input.setSelectionRange(mention.start+selected.length,mention.start+selected.length)
    })
  }
  useEffect(()=>{
    if(!mentionOpen)return
    return pushBackHandler(()=>{dismissedMention.current=field.current?.selectionStart??null;setMentionCaret(null);return true})
  },[mentionOpen])
  const scrolling=useChatBottomFollow({viewport:log,content:entries,active:chatOpen,scope:groupKey,rows:'.qj-circle-message',onFollowChange:setFollowing})
  const activeIds=useMemo(()=>new Set(members.map(a=>a.id)),[members])
  const messages=useMemo(()=>history.filter(m=>m.authorId===null||activeIds.has(m.authorId)),[history,activeIds])
  const messagesRef=useRef<CircleMessage[]>([])
  messagesRef.current=messages
  // 群聊发送串行队列：回复进行中再发/点选卡片都排队依次跑，
  // 任务落盘（circleQueue），刷新恢复 pending、running 转待确认防重发。
  const [queueJobs,setQueueJobs]=useState<CircleQueueJob[]>(()=>loadCircleQueue(localStorage,legacyGroupKey))
  const queueRef=useRef(queueJobs)
  const groupRunning=useRef(false)
  const queueRecovered=useRef(false)
  const tagletFlight=useRef(new Set<string>())
  // 225 窗口化：只渲染近 40 条，点「加载更早」扩窗；草稿每键重渲染
  // 也只碰这 40 行，不再全历史 DOM+lexer。
  const [historyLimit,setHistoryLimit]=useState(40)
  const [historyPage,setHistoryPage]=useState<{start:number;end:number}|null>(null)
  const [frozenPage,setFrozenPage]=useState<FrozenPageData|null>(null)
  const frozenRequest=useRef(0)
  const frozenCount=frozenGroupCount(toolConversationId)
  function clearFrozenGroup(){++frozenRequest.current;setFrozenPage(null)}
  useEffect(()=>{clearFrozenGroup()},[toolConversationId,chatOpen])
  async function openFrozenGroup(start?:number,messageId?:string){
    const request=++frozenRequest.current
    try{
      const page=await readFrozenGroupPage(toolConversationId,{start,count:40,messageId})
      if(request!==frozenRequest.current)return
      if(!page.rows.length){setNotice('没有找到冻结原文');return}
      scrolling.pause();setFrozenPage(page)
      if(messageId)window.setTimeout(()=>document.querySelector('[data-message-id="'+CSS.escape(messageId)+'"]')?.scrollIntoView({block:'center'}),120)
    }catch(error){if(request===frozenRequest.current)setNotice('冻结聊天包读取失败：'+String((error as Error).message||error))}
  }
  const historyStart=historyPage?Math.min(historyPage.start,Math.max(0,messages.length-1)):Math.max(0,messages.length-historyLimit)
  const historyEnd=historyPage?Math.min(historyPage.end,messages.length):messages.length
  const visibleMessages=messages.slice(historyStart,historyEnd)
  function loadOlderGroup(){
    scrolling.pause()
    if(historyPage||historyLimit>=120){
      const start=Math.max(0,historyStart-40)
      setHistoryPage({start,end:Math.min(messages.length,start+120)})
    }else setHistoryLimit(n=>Math.min(120,n+40))
  }
  function loadNewerGroup(){
    const end=Math.min(messages.length,historyEnd+40)
    if(end===messages.length){setHistoryPage(null);setHistoryLimit(120)}
    else setHistoryPage({start:Math.max(0,end-120),end})
  }
  function jumpLatestGroup(){clearFrozenGroup();if(historyPage){setHistoryPage(null);setHistoryLimit(40)}scrolling.jump()}
  useEffect(()=>{
    if(!jumpRequest)return
    const index=messages.findIndex(row=>row.id===jumpRequest.id)
    if(index<0){if(hasFrozenGroupMessage(toolConversationId,jumpRequest.id))void openFrozenGroup(undefined,jumpRequest.id);else setNotice('原消息已删除或不在当前群聊');onJumpConsumed?.();return}
    clearFrozenGroup()
    jumpToGroupMessage(jumpRequest.id,index)
    onJumpConsumed?.()
  },[jumpRequest?.nonce,messages])
  const memberById=useMemo(()=>new Map(members.map(m=>[m.id,m])),[members])
  const toolsByMessage=useMemo(()=>{
    const map=new Map<string,typeof toolCalls>()
    if(showToolCalls)for(const call of toolCalls){
      const list=map.get(call.messageId)
      if(list)list.push(call);else map.set(call.messageId,[call])
    }
    return map
  },[toolCalls,showToolCalls])
  const [messageAction,setMessageAction]=useState('')
  const [messageEdit,setMessageEdit]=useState<CircleMessage|null>(null)
  const [selected,setSelected]=useState<string[]|null>(null)
  const [posterOpen,setPosterOpen]=useState(false)
  const [albumImage,setAlbumImage]=useState<{src:string;row:CircleMessage}|null>(null)
  const [notice,setNotice]=useState('')
  const deleteBusy=useRef(false)
  const hold=useRef<{timer:ReturnType<typeof setTimeout>;x:number;y:number}|null>(null)
  const stopHold=()=>{if(hold.current)clearTimeout(hold.current.timer);hold.current=null}
  useEffect(()=>()=>stopHold(),[chatOpen,groupKey])
  const suppressPhoto=useRef(false)
  
  useEffect(()=>{
    if(!chatOpen||(!selected&&!messageAction&&!albumImage))return
    return pushBackHandler(()=>{
      if(posterOpen||messageEdit)return false
      if(albumImage)setAlbumImage(null)
      else if(selected)setSelected(null)
      else setMessageAction('')
      return true
    })
  },[chatOpen,selected,messageAction,albumImage,posterOpen,messageEdit])
  useEffect(()=>{
    if(!messageAction)return
    const outside=(event:PointerEvent)=>{
      if(event.target instanceof Element&&!event.target.closest('.qj-circle-message'))setMessageAction('')
    }
    document.addEventListener('pointerdown',outside,true)
    return ()=>document.removeEventListener('pointerdown',outside,true)
  },[messageAction])
  useEffect(()=>{
    if(!notice)return
    const timer=setTimeout(()=>setNotice(''),2300)
    return ()=>clearTimeout(timer)
  },[notice])
  function toggleSelected(id:string){
    setSelected(old=>old?.includes(id)?old.filter(value=>value!==id):[...(old||[]),id])
  }
  async function removeMessages(allIds:string[]){
    // 正在被接住的排队气泡不可删/撤回（多选绕过气泡菜单也拦）。
    const runningIds=new Set(queueRef.current.filter(job=>job.status==='running').map(job=>job.userMessageId))
    const ids=allIds.filter(id=>!runningIds.has(id))
    if(ids.length!==allIds.length)setGroupError('正在被接住的排队消息不能删除，等这一轮回完再删。')
    if(!ids.length||deleteBusy.current)return
    deleteBusy.current=true
    try{
      if(!await confirmDialog({title:'删除消息',message:ids.length===1?'删除这条群聊消息？':'删除选中的 '+ids.length+' 条群聊消息？',danger:true,confirmLabel:'删除'}))return
      if(!activeChat.current)return
      const removed = assetIdsOfMessages(historyRef.current.filter(row=>ids.includes(row.id)))
      const before = historyRef.current
      if(saveHistory(old=>old.filter(row=>!ids.includes(row.id)))){
        const receipt = groupPersistRef.current
        if(!await receipt){
          // A failed deletion must not revoke jobs/media or leave an optimistic
          // empty transcript on screen. Don't overwrite newer concurrent edits.
          if(groupPersistRef.current===receipt){
            const durable = currentGroupChat()?.messages as CircleMessage[]|undefined
            historyRef.current = durable || before
            setHistory(historyRef.current)
          }
          return
        }
        setSelected(null)
        // 排队任务随已确认落盘的用户消息删除一并撤下；撤掉堵队头
        // 的等待确认后，后面 pending 续上触发不卡死。
        if(queueRef.current.some(job=>ids.includes(job.userMessageId)&&job.status!=='running')){
          persistQueue(queueRef.current.filter(job=>job.status==='running'||!ids.includes(job.userMessageId)))
          if(!groupRunning.current&&!request.current)schedulePump()
        }
        // Shared physical DELETE checks both private/group references again
        // after the transaction is open. Only explicitly removed assets enter it.
        for(const asset of removed){
          try{
            const response=await localHandle(chatMediaPath(asset),{method:'DELETE'})
            if(!response.ok)throw Error('HTTP '+response.status)
          }catch(error){
            recordUserNotice('群聊消息已删除，附件字节暂保留：'+(error instanceof Error?error.message:String(error)),'附件清理')
          }
        }
      }
    }finally{deleteBusy.current=false}
  }
  async function saveGroupAlbum(owner:string,entry:NonNullable<typeof albumImage>){
    setAlbumImage(null)
    try{
      const response=entry.src.startsWith('/api/attachments/')?await localHandle(entry.src,{method:'GET'}):await fetch(entry.src)
      if(!response.ok||Number(response.headers.get('content-length'))>ALBUM_LIMIT)throw Error('图片不可用或超过相册大小限制')
      const blob=await response.blob()
      await addAlbumPhoto(owner,blob,{note:'来自群聊',date:localDayKey(entry.row.at)})
      if(activeChat.current)setNotice('已存入相册')
    }catch(error){if(activeChat.current)setGroupError(error instanceof Error?error.message:'无法存入相册')}
  }
  function openGroupMenu(row:CircleMessage,target?:HTMLElement){
    const selection=window.getSelection()
    const selectedText=selection&&!selection.isCollapsed&&target?.closest('.qj-circle-message')?.contains(selection.anchorNode)
      ?selection.toString().trim():undefined
    setActionSelectedText(selectedText||undefined)
    setMessageAction(row.id)
  }
  function quoteGroup(row:CircleMessage){
    const quote=makeQuote({conversationId:toolConversationId,messageId:row.id,
      authorName:row.authorId===null?(userName||'我'):row.authorName,
      text:row.authorId===null?row.text:stripTagletCards(cleanupMessageText(row.text)),
      selectedText:actionSelectedText,source:'group',assistantId:row.authorId||undefined})
    setMessageAction('')
    if(!quote)return
    setPendingQuote(quote)
    requestAnimationFrame(()=>field.current?.focus({preventScroll:true}))
  }
  function favoriteGroup(row:CircleMessage){
    setMessageAction('')
    const plain=row.authorId===null?row.text:stripTagletCards(cleanupMessageText(row.text))
    const anchor={conversationId:toolConversationId,messageId:row.id,source:'group' as const,assistantId:row.authorId||undefined}
    const authorName=row.authorId===null?(userName||'我'):row.authorName
    try{
      // 整条收藏统一口径：正文+代码都存并明示（planFavoriteCards）。
      const plan=planFavoriteCards({plain,selectedText:actionSelectedText,authorName,anchor})
      if(!plan.cards.length)return
      for(const card of plan.cards)saveUserFavorite(localStorage,card)
      setNotice(plan.notice)
    }catch(error){const text=error instanceof Error?error.message:'收藏失败';setGroupError(text);recordUserNotice(text,'短暂提示 · 收藏')}
  }
  function jumpToGroupQuote(quote:ChatQuote){
    const index=messages.findIndex(row=>row.id===quote.messageId)
    if(index<0){setNotice('原消息已删除，引用快照还留着');return}
    jumpToGroupMessage(quote.messageId,index)
  }
  function jumpToGroupMessage(messageId:string,index:number){
    scrolling.pause()
    const start=Math.max(0,Math.min(index-20,messages.length-40))
    setHistoryPage({start,end:Math.min(messages.length,start+40)})
    let tries=0
    const locate=()=>{
      const el=document.querySelector('[data-message-id="'+CSS.escape(messageId)+'"]') as HTMLElement|null
      if(el){el.scrollIntoView({block:'center',behavior:'smooth'})
        el.style.outline='2px solid var(--accent-color,#c46a5a)';el.style.outlineOffset='2px'
        window.setTimeout(()=>{el.style.outline='';el.style.outlineOffset=''},2400);return}
      if(++tries<12)window.setTimeout(locate,150)
    }
    window.setTimeout(locate,120)
  }
  async function saveGroupPhotoToGallery(){
    if(!chatPhoto)return
    const src=chatPhoto.sources[0]
    setChatPhoto(null)
    try{
      // 群聊附件字节只在本机：与私聊存相册同口径读原件，不裸 fetch
      // 相对路径（本地模式没有后端、必失败）。
      const response=src.startsWith('/api/attachments/')?await localHandle(src,{method:'GET'}):await fetch(assetUrl(src))
      if(!response.ok)throw Error('无法读取图片原件')
      const blob=await response.blob()
      const native=(globalThis as any).AiHomeSystem
      if(typeof native?.saveImageToGallery==='function'){
        const dataUrl=await new Promise<string>((resolve,reject)=>{
          const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(Error('图片读取失败'));reader.readAsDataURL(blob)})
        const result=JSON.parse(native.saveImageToGallery('qijian.png',dataUrl.slice(dataUrl.indexOf(',')+1)))
        if(!result.ok)throw Error(result.error||'保存失败')
      }else{
        const url=URL.createObjectURL(blob)
        const link=document.createElement('a');link.href=url;link.download='qijian.png';link.click()
        window.setTimeout(()=>URL.revokeObjectURL(url),4000)
      }
      setNotice('已保存到手机相册')
    }catch(error){const text=error instanceof Error?error.message:'无法保存照片';setGroupError(text);recordUserNotice(text,'短暂提示 · 相册')}
  }
  // 流式增量上屏：90ms 节流（与私聊同一 painter），关流式显示时
  // 只攒不刷、完成整段出现；liveRef 留最新值供停止/失败保留半截。
  function startLive(member:Member,messageId:string,initialText=''){
    const initial:LiveReply={member,messageId,text:initialText,reasoning:''}
    liveRef.current=initial;setLive(initial)
    const painter=createStreamPainter<LiveReply>(value=>setLive(value))
    return {
      onDelta:(delta:{text:string;reasoning:string})=>{
        const next:LiveReply={member,messageId,text:delta.text,reasoning:delta.reasoning}
        liveRef.current=next
        if(streamOutput)painter.queue(next)
      },
      finish:()=>{painter.flush();liveRef.current=null;setLive(null)},
    }
  }
  function stopGroupReply(){request.current?.abort()}
  // 重生成/继续生成与私聊一致：原位、messageId 锚点不变、流式上屏；
  // 停止/失败保留已流文本标 incomplete 可继续，空白失败恢复原行。
  function noteDeliveredEmotion(row:CircleMessage){
    if(!isLocalMode()||!row.authorId)return
    void recordCircleReplyEmotion(row.authorId,toolConversationId,row.id)
      .catch(error=>recordUserNotice('群聊情绪未能保存：'+(error instanceof Error?error.message:String(error)),'存储落盘'))
  }
  async function rerunGroup(row:CircleMessage,mode:'regenerate'|'continue'){
    const rowIndex=messages.findIndex(item=>item.id===row.id)
    // 重生成挂任一条助手回复（后续消息保留、分支版本不丢）；
    // 继续生成只续最末条未完成回复。生成中由 busy 禁用入口。
    if(!reply||!row.authorId||request.current||groupRunning.current||sendGesture.current||rowIndex<0||(mode==='continue'&&rowIndex!==messages.length-1))return
    const member=members.find(author=>author.id===row.authorId)
    const recent=(mode==='continue'?messages:messages.slice(0,rowIndex)).slice(-18)
    if(!member||!recent.some(entry=>entry.authorId===null))return
    if(mode==='continue'&&!row.text.trim())return
    const controller=new AbortController()
    const fishRoundId=fishRoundToken(toolConversationId,member.id)
    request.current=controller;setBusy(true);setGroupError('')
    const liveRun=startLive(member,row.id,mode==='continue'?row.text:'')
    try{
      const result=await reply(member.id,recent,controller.signal,
        {conversationId:toolConversationId,messageId:row.id},
        {onDelta:liveRun.onDelta,...(mode==='continue'?{continuePrefix:row.text}:{})})
      if(!result.text.trim()&&!result.attachments?.length)throw Error('模型没有返回可显示的文字或媒体')
      if(saveHistory(old=>old.map(item=>item.id===row.id
        ?withNewMessageVersion(item,{text:result.text,attachments:mode==='continue'?[...circleAttachments(item),...(result.attachments||[])]:result.attachments,reasoning:result.reasoning||undefined,reasoningMs:result.reasoningMs||undefined,incomplete:result.incomplete||undefined,at:iso()}):item))&&await groupPersistRef.current){
        const delivered=currentGroupChat()?.messages.find((item:CircleMessage)=>item.id===row.id)
        if(delivered)noteDeliveredEmotion(delivered)
        if(fishRoundId)recordFishMessage({roundId:fishRoundId,conversationId:toolConversationId,assistantId:member.id,messageId:row.id,role:'assistant',text:result.text})
      }
      if(result.warnings?.length)setGroupError(member.name+'：'+result.warnings.join('；'))
    }catch(error){
      const partial=liveRef.current
      if(partial&&partial.text.trim()&&partial.text!==row.text)
        saveHistory(old=>old.map(item=>item.id===row.id
          ?withNewMessageVersion(item,{text:partial.text,reasoning:partial.reasoning||item.reasoning,incomplete:true,at:iso()}):item))
      if(!controller.signal.aborted)setGroupError(member.name+'：'+circleReplyHint(error))
    }finally{
      liveRun.finish()
      if(request.current===controller){request.current=null;setBusy(false)}
      pumpQueue()
    }
  }
  const me={id:'',name:'我',avatar:userAvatar}
  useEffect(()=>()=>request.current?.abort(),[])
  useLayoutEffect(()=>observeComposerSize(field.current),[chatOpen,groupDraft,tray,mentionOpen])
  useEffect(()=>{
    // 切走群页不中止生成（与私聊同口径）：常驻队列继续整批接住，
    // 只有组件真卸载才中止。隐藏只收托盘/附件读取。
    if(!chatOpen){fileRead.current?.abort();setTray(null);return}
    const rows=(readCircleRows(members).rows as CircleMessage[])
      .filter(row=>row&&typeof row.id==='string'&&isMessage(row))
    if(rows.length){
      const byId=new Map(rows.map(row=>[row.id,row]))
      for(const row of historyRef.current)if(!byId.has(row.id))byId.set(row.id,row)
      const merged=[...byId.values()]
      if(merged.length!==historyRef.current.length){historyRef.current=merged;setHistory(merged)}
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[chatOpen,groupKey])
  function dismissTray(restoreFocus=false){
    setTray(null)
    if(restoreFocus&&tray==='modes')trayFocus.current?.focus({preventScroll:true})
  }
  useEffect(()=>{
    if(!chatOpen||!tray||tray==='notebook')return
    const off=pushBackHandler(()=>{dismissTray(true);return true})
    const dismiss=(e:PointerEvent)=>{
      if(e.target instanceof Element&&!e.target.closest('[data-circle-tray],[data-circle-tray-button]')&&tray!=='voice')dismissTray()
    }
    document.addEventListener('pointerdown',dismiss)
    if(tray==='modes')document.querySelector<HTMLButtonElement>('.qj-circle-mode[aria-checked=true]')?.focus({preventScroll:true})
    return ()=>{off();document.removeEventListener('pointerdown',dismiss)}
  },[chatOpen,tray])
  function canSwitchTray(){return !(tray==='notebook'&&notebookHost.current?.querySelector('.qj-notebook textarea'))}
  function toggleTray(next:Tray){if(canSwitchTray()){onCloseSearch?.();setTray(current=>current===next?null:next)}}
  function insertDraft(value:string){
    const start=field.current?.selectionStart??groupDraft.length,end=field.current?.selectionEnd??start
    setGroupDraft(groupDraft.slice(0,start)+value+groupDraft.slice(end));setTray(null)
    requestAnimationFrame(()=>{field.current?.focus({preventScroll:true});field.current?.setSelectionRange(start+value.length,start+value.length)})
  }
  async function pickGroupFiles(files:FileList|File[]){
    const all=Array.from(files), list=all.slice(0,Math.max(0,8-groupAttachments.length))
    const overflow=all.length-list.length
    if(!list.length){if(overflow)setGroupError('每条消息最多 8 个附件，请移除已有附件后再添加。');return}
    fileRead.current?.abort()
    const controller=new AbortController()
    fileRead.current=controller
    setReadingMedia(true);setGroupError(overflow?'每条消息最多 8 个附件，另外 '+overflow+' 个未添加。':'')
    const added:DraftAttachment[]=[]
    try{
      for(const file of list){
        try{
          // 群聊附件本地落盘（远程网关也不外送），assetId 形态与私聊一致。
          const attachment:DraftAttachment=await readChatAttachment(file,controller.signal,{localOnly:true})
          if((attachment.type.startsWith('image/')||attachment.type.startsWith('audio/'))&&!attachment.assetId)
            throw Error('附件未保存，请重试')
          added.push(attachment)
        }catch(error){
          if(controller.signal.aborted)throw error
          setGroupError(file.name+' · '+(error instanceof Error?error.message:'附件读取失败'))
        }
      }
      if(activeChat.current&&added.length)
        setGroupAttachments(old=>[...old,...added].slice(0,8))
    }catch{/* 已取消的读取不报错 */}
    finally{if(fileRead.current===controller){fileRead.current=null;setReadingMedia(false)}}
  }
  async function addGroupSticker(url:string){
    if(readingMedia||groupAttachments.length>=8)return
    setReadingMedia(true);setGroupError('');setTray(null)
    try{
      const {base64:_,...sticker}=stickerAttachment(url)
      const saved=await persistChatMedia(sticker,{localOnly:true})
      if(activeChat.current)setGroupAttachments(old=>[...old,{...saved,sticker:true}].slice(0,8))
    }catch(error){if(activeChat.current)setGroupError(error instanceof Error?error.message:'表情保存失败')}
    finally{setReadingMedia(false)}
  }
  const storedAttachments=(list:DraftAttachment[]):CircleAttachment[]=>list.map(
    ({name,type,size,assetId,sticker,textContent,voiceTranscript,voiceRecognitionFailure})=>({
      name,type,size,...(assetId?{assetId}:{}),...(sticker?{sticker:true}:{}),
      ...(textContent?{textContent}:{}),...(voiceTranscript?{voiceTranscript}:{}),
      ...(voiceRecognitionFailure?{voiceRecognitionFailure}:{}),
    }))
  function acceptGroupUserMessage(userMessage:CircleMessage,delivery:ReturnType<typeof circleReplyTargets>){
    setGroupError('')
    if(!saveHistory(old=>[...old,userMessage]))return false
    // 群聊登记：晚安/别查/回来对每位成员登记哨兵，回复清未回计数
    // （与私聊同一口径，群里回了私聊不再追）。
    for(const m of members){try{sentinelEventFromUserText(m.id,userMessage.text);relievePulse(m.id,{id:userMessage.id})}catch{}}
    jumpLatestGroup()
    if(delivery.lastSpeaker)savePrefs({...prefs,lastSpeaker:delivery.lastSpeaker})
    const fishRoundId=fishRoundToken(toolConversationId)
    // 与私聊同一口径：有回复目标时等首个成功回复再结算（先用户后助手）；
    // 无人回复的发言本身已成立，当场结算。
    if(fishRoundId&&!delivery.targets.length)recordFishMessage({roundId:fishRoundId,conversationId:toolConversationId,assistantId:members[0].id,messageId:userMessage.id,role:'user',text:userMessage.text})
    enqueueGroupTurn(userMessage,delivery,fishRoundId)
    return true
  }
  async function sendGroup(){
    // 忙时照样能发：消息先落盘进记录，回复任务进落盘队列依次跑。
    if(sendGesture.current||readingMedia||!members.length)return
    const source=field.current,selected=groupAttachments
    sendGesture.current=true
    let text:string
    let delivery:ReturnType<typeof circleReplyTargets>
    try{
      const value=ime.readText(groupDraft)
      text=(typeof value==='string'?value:await value).trim()
      if(!activeChat.current||field.current!==source||(!text&&!selected.length))return
      delivery=circleReplyTargets(members,text,prefs)
      if(delivery.targets.length&&!reply){setGroupError('聊天室未配置可用的对话服务。');return}
    }finally{sendGesture.current=false}
    const userMessage:CircleMessage={id:id(),at:iso(),authorId:null,authorName:'用户',text,
      ...(pendingQuote?{quote:pendingQuote}:{}),
      ...(selected.length?{attachments:storedAttachments(selected)}:{})}
    if(!acceptGroupUserMessage(userMessage,delivery))return
    setPendingQuote(null)
    setGroupDraft(current=>current.trim()===text?'':current)
    setGroupAttachments(current=>current.filter(item=>!selected.includes(item)))
    setTray(null);setMentionCaret(null)
  }
  // 语音条：先落盘上屏，异步转写回填附件，再进同一回复队列
  // （与私聊语音条同一口径；转写失败标明、不猜内容）。
  async function sendGroupVoice(file:File){
    if(!members.length)return false
    let attachment:DraftAttachment
    try{
      attachment=await readChatAttachment(file,undefined,{localOnly:true}) as DraftAttachment
      if(!attachment.assetId)throw Error('语音存储未确认，请重试')
    }catch(error){
      setGroupError(error instanceof Error?error.message:'语音发送失败，请重试')
      return false
    }
    const userMessage:CircleMessage={id:id(),at:iso(),authorId:null,authorName:'用户',text:'',
      attachments:storedAttachments([attachment])}
    if(!saveHistory(old=>[...old,userMessage]))return false
    jumpLatestGroup()
    void (async()=>{
      const {transcript,failure}=await resolveUserVoiceTranscript({
        supplied:'',canRecognize:!!transcribe,
        recognize:()=>transcribe!(file,new AbortController().signal),
      })
      const ready:CircleAttachment={...storedAttachments([attachment])[0],
        ...(transcript?{voiceTranscript:transcript}:{}),
        ...(failure?{voiceRecognitionFailure:failure}:{})}
      saveHistory(old=>old.map(row=>row.id===userMessage.id?{...row,attachments:[ready]}:row))
      for(const m of members){try{sentinelEventFromUserText(m.id,transcript);relievePulse(m.id,{id:userMessage.id})}catch{}}
      const delivery=circleReplyTargets(members,transcript,prefs)
      if(delivery.targets.length&&!reply){setGroupError('聊天室未配置可用的对话服务。');return}
      if(delivery.lastSpeaker)savePrefs({...prefs,lastSpeaker:delivery.lastSpeaker})
      const fishRoundId=fishRoundToken(toolConversationId)
      if(fishRoundId&&!delivery.targets.length)recordFishMessage({roundId:fishRoundId,conversationId:toolConversationId,assistantId:members[0].id,messageId:userMessage.id,role:'user',text:transcript})
      enqueueGroupTurn({...userMessage,attachments:[ready]},delivery,fishRoundId)
    })()
    return true
  }
  // 整批一轮：连发几条一起接住，目标取并集（@指定只有被@的接），
  // 两位各回一轮不重复接同一批。返回还没接住的助手 id：失败/停止
  // 整批转等待确认时只留没接的，已成功回的那位重试时不再重复回。
  async function runGroupTurn(batch:ReturnType<typeof takeCircleBatch>){
    const empty={remainingTargetIds:[] as string[],aborted:false}
    if(!reply)return {...empty,remainingTargetIds:batch.targetIds}
    const userMessages=batch.userMessageIds
      .map(messageId=>messagesRef.current.find(row=>row.id===messageId))
      .filter(Boolean) as CircleMessage[]
    if(!userMessages.length)return empty
    const targets=batch.targetIds.map(targetId=>members.find(member=>member.id===targetId)).filter(Boolean) as Member[]
    if(!targets.length)return empty
    // 上下文含整批：从批首往前留 18 条，批本身多长都整批在内。
    const firstIndex=messagesRef.current.findIndex(row=>row.id===userMessages[0].id)
    const recent=messagesRef.current.slice(Math.max(0,firstIndex-18))
    const controller=new AbortController()
    request.current=controller
    const failed:string[]=[]
    const queue=[...targets];const replied=new Set<string>();const succeeded=new Set<string>()
    try{
      for(let qi=0;qi<queue.length;qi++){const target=queue[qi];replied.add(target.id)
        if(controller.signal.aborted)break
        const messageId=id()
        const liveRun=startLive(target,messageId)
        try{
          const result=await reply(target.id,[...recent],controller.signal,
            {conversationId:toolConversationId,messageId},
            {onDelta:liveRun.onDelta,batchIds:batch.userMessageIds})
          if(!result.text.trim()&&!result.attachments?.length){failed.push(target.name+'：模型没有返回可显示的文字或媒体');continue}
          if(result.warnings?.length)failed.push(target.name+'：'+result.warnings.join('；'))
          const row:CircleMessage={id:messageId,at:iso(),authorId:target.id,authorName:target.name,text:result.text,
            ...(result.attachments?.length?{attachments:result.attachments}:{}),
            ...(result.reasoning?{reasoning:result.reasoning}:{}),...(result.reasoningMs?{reasoningMs:result.reasoningMs}:{}),
            ...(result.incomplete?{incomplete:true}:{})}
          if(!saveHistory(old=>[...old,row])||!await groupPersistRef.current){
            failed.push(target.name+'：回复未能落盘');continue
          }
          succeeded.add(target.id)
          for(const job of batch.jobs){
            const userMessage=userMessages.find(row2=>row2.id===job.userMessageId)
            if(job.fishRoundId&&userMessage)recordFishMessage({roundId:job.fishRoundId,conversationId:toolConversationId,assistantId:target.id,messageId:userMessage.id,role:'user',text:userMessage.text})
          }
          const firstFish=batch.jobs.find(job=>job.fishRoundId)?.fishRoundId
          if(firstFish)recordFishMessage({roundId:firstFish,conversationId:toolConversationId,assistantId:target.id,messageId:row.id,role:'assistant',text:row.text})
          noteDeliveredEmotion(row)
          recent.push(row)
          // 助手回复里 @对方 → 对方接话一次，防循环。
          for(const next of circleMentionFollowUps(members,target.id,result.text,replied))queue.push(next)
        }catch(error){
          // 停止/失败保留已流文本，标 incomplete 可继续生成（私聊同口径）。
          const partial=liveRef.current
          if(partial&&partial.text.trim()){
            const row:CircleMessage={id:messageId,at:iso(),authorId:target.id,authorName:target.name,
              text:partial.text,...(partial.reasoning?{reasoning:partial.reasoning}:{}),incomplete:true}
            if(saveHistory(old=>old.some(item=>item.id===messageId)?old:[...old,row]))recent.push(row)
          }
          if(!controller.signal.aborted)failed.push(target.name+'：'+circleReplyHint(error))
        }finally{liveRun.finish()}
      }
    }finally{
      if(request.current===controller)request.current=null
      if(!controller.signal.aborted&&failed.length)setGroupError(failed.join('；'))
      if(controller.signal.aborted||failed.length&&succeeded.size<queue.length)
        recordUserNotice('群聊连发批次未全部接住，已保留为等待确认，可点排队气泡整批发送或撤回，不会自动重发。','连续发送')
    }
    return {
      remainingTargetIds:queue.filter(target=>!succeeded.has(target.id)).map(target=>target.id),
      aborted:controller.signal.aborted,
    }
  }
  const queueStorageKey=()=>currentGroupChat()?.legacyGroupKey||legacyGroupKey
  function applyQueue(jobs:CircleQueueJob[]){
    queueRef.current=jobs;setQueueJobs(jobs)
    // 只认马上会自动接的 pending；等待确认等他拍板，不堵自主生活。
    ;(globalThis as any).__qijianCircleQueued=jobs.some(job=>job.status==='needs_review')
      ?0:jobs.filter(job=>job.status==='pending').length
  }
  // 返回是否真落盘（审计4）：dispatch 前必须查，失败不假装成功。
  function persistQueue(jobs:CircleQueueJob[],durable=true):boolean{
    applyQueue(jobs)
    if(!durable)return true
    try{saveCircleQueue(localStorage,queueStorageKey(),jobs);return true}
    catch{setGroupError('排队任务未能落盘，已保留为等待确认；清理空间后整批发送或撤回。');recordUserNotice('群聊排队任务未能落盘，已保留为等待确认。','连续发送');return false}
  }
  const batchTimer=useRef<number|null>(null)
  useEffect(()=>()=>{if(batchTimer.current)window.clearTimeout(batchTimer.current)},[])
  function schedulePump(delay=CONTINUOUS_BATCH_MS){
    if(batchTimer.current)window.clearTimeout(batchTimer.current)
    batchTimer.current=window.setTimeout(()=>{batchTimer.current=null;pumpQueue()},delay)
  }
  function pumpQueue(){
    if(groupRunning.current||request.current||!queueRecovered.current)return
    const batch=takeCircleBatch(queueRef.current)
    // 等待确认批次堵住后面不跳序；没任务就收忙态。
    if(!batch.jobs.length){setBusy(false);return}
    groupRunning.current=true;setBusy(true)
    ;(globalThis as any).__qijianCircleBusy=((globalThis as any).__qijianCircleBusy||0)+1
    const batchIds=batch.jobs.map(job=>job.id)
    void (async()=>{
      let outcome={remainingTargetIds:batch.targetIds,aborted:false}
      let dispatched=false
      try{
        // 持久确认成功才 dispatch（审计4）：用户消息历史先落盘、
        // 队列 running 再落盘，任一失败整批转等待确认不向上游发，
        // 防重启自动重发重复收费/工具副作用。
        if(!await groupPersistRef.current){
          outcome={remainingTargetIds:batch.targetIds,aborted:false}
          persistQueue(patchCircleJobs(queueRef.current,batchIds,'needs_review'))
          setGroupError('群聊记录未能落盘，本轮未发送，已保留为等待确认；清理空间后整批发送。')
          return
        }
        const gate=persistCircleBatchForDispatch(localStorage,queueStorageKey(),queueRef.current,batchIds)
        applyQueue(gate.jobs)
        if(!gate.ok){
          setGroupError('排队任务未能落盘，本轮未发送，已保留为等待确认；清理空间后整批发送。')
          recordUserNotice('群聊排队任务未能落盘，本轮未发送，已保留为等待确认。','连续发送')
          return
        }
        dispatched=true
        outcome=await runGroupTurn(batch)
      }
      finally{
        if(dispatched){
          const persisted=await groupPersistRef.current
          if(persisted&&!outcome.remainingTargetIds.length){
            persistQueue(removeCircleJobs(queueRef.current,batchIds))
          }else{
            // 失败/停止/落盘未确认：整批等待确认，只留没接住的助手，
            // 已成功那位重试不重复接；不静默丢、不自动重发。
            const remaining=persisted&&outcome.remainingTargetIds.length
              ?outcome.remainingTargetIds:batch.targetIds
            persistQueue(queueRef.current.map(job=>batchIds.includes(job.id)
              ?{...job,status:'needs_review' as const,targetIds:remaining}:job))
          }
        }
        groupRunning.current=false;setBusy(false)
        ;(globalThis as any).__qijianCircleBusy=Math.max(0,((globalThis as any).__qijianCircleBusy||1)-1)
        if(dispatched)pumpQueue()
      }
    })()
  }
  function enqueueGroupTurn(userMessage:CircleMessage,delivery:ReturnType<typeof circleReplyTargets>,fishRoundId:string|null=null){
    if(!delivery.targets.length)return
    // 同步进内存队列（气泡立刻标已排队、攒批计时从发送时刻算）：
    // 等消息落盘才入队会让落盘慢时连发被拆成两轮。落盘队列等
    // 用户消息落盘确认后再写，消息没落盘时任务不冒充可恢复
    // （恢复会因找不到消息丢弃）；pump dispatch 前再查历史落盘，
    // 没落盘整批等待确认不向上游发（审计4）。
    const jobs=enqueueCircleJob(queueRef.current,{
      id:userMessage.id,userMessageId:userMessage.id,
      targetIds:delivery.targets.map(target=>target.id),
      ...(fishRoundId?{fishRoundId}:{}),createdAt:Date.now(),
    })
    if(jobs!==queueRef.current)persistQueue(jobs,false)
    void groupPersistRef.current.then(persisted=>{
      if(persisted)persistQueue(queueRef.current)
    })
    // 生成中不打断，说完 pump 整批接住；空闲停手短间隔攒批触发。
    if(groupRunning.current||request.current)pumpQueue()
    else schedulePump()
  }
  // 恢复（审计3衍生）：常驻挂载不靠打开群页；等专库真水合后按
  // 真实群历史裁决——空历史真空时孤儿清理，不再提前退出永久挂
  // 着堵自主；未水合不拿空读误判；损坏隔离转等待确认不自动发。
  useEffect(()=>{
    if(!queueReady||queueRecovered.current)return
    let cancelled=false
    void (async()=>{
      try{await warmupLargeChats()}catch{/* 群损坏走下方隔离口径 */}
      if(cancelled||queueRecovered.current)return
      if(largeChatGroupWarmupError()||!groupChatHydrated()){
        queueRecovered.current=true
        const error=largeChatGroupWarmupError()
        setGroupError(error instanceof Error?error.message:'群聊记录未能读取，排队任务已保留为等待确认。')
        persistQueue(queueRef.current.map(job=>job.status==='needs_review'?job:{...job,status:'needs_review' as const}))
        return
      }
      const rows=(readCircleRows(members).rows as CircleMessage[])
        .filter(row=>row&&typeof row.id==='string'&&isMessage(row))
      const byId=new Map(rows.map(row=>[row.id,row]))
      for(const row of historyRef.current)if(!byId.has(row.id))byId.set(row.id,row)
      const mergedRows=[...byId.values()]
      historyRef.current=mergedRows;setHistory(mergedRows)
      // 双键合并：水合前按成员键、水合后按 legacy 键存的任务都认，
      // 内存里刚入队的也认，同 id 内存较新胜，不丢不重复。
      const jobsById=new Map<string,CircleQueueJob>()
      for(const key of [...new Set([groupKey,queueStorageKey()])])
        for(const job of loadCircleQueue(localStorage,key))jobsById.set(job.id,job)
      for(const job of queueRef.current)jobsById.set(job.id,job)
      const recovered=recoverCircleQueue([...jobsById.values()],mergedRows)
      queueRecovered.current=true
      persistQueue(recovered.jobs)
      pumpQueue()
    })()
    return ()=>{cancelled=true}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[queueReady,groupKey])
  // 群聊卡片点选：已选状态记到原消息（随群聊记录落盘/备份），
  // 所选文本以用户发言（authorId=null）进同一发送队列，归属正确。
  function chooseGroupTaglet(row:CircleMessage,blockKey:string,resolution:TagletResolution,sendText:string){
    if(!sendText.trim()||!members.length)return
    const flightKey=row.id+':'+blockKey
    if(tagletFlight.current.has(flightKey))return
    const current=messagesRef.current.find(item=>item.id===row.id)
    if(!current||current.tagletChoices?.[blockKey])return
    const delivery=circleReplyTargets(members,sendText,prefs)
    if(delivery.targets.length&&!reply){setGroupError('聊天室未配置可用的对话服务。');return}
    tagletFlight.current.add(flightKey)
    const userMessage:CircleMessage={id:id(),at:iso(),authorId:null,authorName:'用户',text:sendText}
    setGroupError('')
    let applied=false
    const saved=saveHistory(old=>{
      if(!old.some(item=>item.id===row.id&&!item.tagletChoices?.[blockKey]))return old
      applied=true
      return [...old.map(item=>item.id===row.id?{...item,tagletChoices:applyTagletResolution(item.tagletChoices,blockKey,resolution)}:item),userMessage]
    })
    if(!saved||!applied){tagletFlight.current.delete(flightKey);return}
    jumpLatestGroup()
    if(delivery.lastSpeaker)savePrefs({...prefs,lastSpeaker:delivery.lastSpeaker})
    // 点选发言与手打发言同一鱼塘判定，不绕过。
    const fishRoundId=fishRoundToken(toolConversationId)
    if(fishRoundId&&!delivery.targets.length)recordFishMessage({roundId:fishRoundId,conversationId:toolConversationId,assistantId:members[0].id,messageId:userMessage.id,role:'user',text:userMessage.text})
    enqueueGroupTurn(userMessage,delivery,fishRoundId)
  }
  // 常驻挂载只跑队列，群页没打开不渲染 DOM（审计3衍生）。
  if(!chatOpen)return null
  return <section className="qj-circle-chat" aria-label="聊天室">
    {messageEdit&&<MessageEditDialog key={messageEdit.id} initialText={messageEdit.text} onCancel={()=>setMessageEdit(null)}
      onSave={text=>{
        // 正在被接住的批次不可编辑（编辑框先开、批次后接也拦）。
        if(queueRef.current.some(job=>job.userMessageId===messageEdit.id&&job.status==='running')){
          setGroupError('这条正在被接住，不能编辑了。');return false}
        return saveHistory(old=>old.map(row=>row.id===messageEdit.id?withNewMessageVersion(row,{text}):row))}}/>}
    {posterOpen&&selected&&<ChatPoster messages={messages.filter(row=>selected.includes(row.id)).map(row=>({
      role:row.authorId===null?'user':'assistant',authorName:row.authorId===null?userName||'我':row.authorName,content:row.text,
      stickerSources:row.authorId===null?libraryStickerSources:authorStickerSources.get(row.authorId),
      avatar:assetUrl((row.authorId===null?userAvatar:members.find(member=>member.id===row.authorId)?.avatar)||''),
      attachments:circleAttachments(row).filter(a=>a.type.startsWith('image/')&&a.assetId).map(a=>({name:a.sticker?'表情':'图片',src:localAttachmentUrl(chatMediaPath(a.assetId!)),...(a.sticker?{sticker:true}:{})})),
    }))} assistantName="聊天室" userName={userName||'我'} onClose={()=>setPosterOpen(false)}/>}
    {chatPhoto&&<ChatPhotoViewer photo={chatPhoto} onClose={()=>setChatPhoto(null)} actions={[
      {label:'存入私人相册',onClick:()=>{
        const src=chatPhoto.sources[0]
        const row=messages.find(item=>circleAttachments(item).some(a=>a.assetId&&src.includes(a.assetId)))||messages.at(-1)
        const assetId=row?circleAttachments(row).find(a=>a.assetId&&src.includes(a.assetId))?.assetId:undefined
        setChatPhoto(null)
        if(row&&assetId)setAlbumImage({src:chatMediaPath(assetId),row})
      }},
      {label:'保存到手机相册',onClick:()=>void saveGroupPhotoToGallery()},
    ]}/> }
    <header className="qj-topbar qj-circle-chat-top">
      <button type="button" className="qj-icon" data-circle-tray-button aria-label="返回" onClick={onBack}><IconBack size={18}/></button>
      <div className="qj-circle-roster" aria-label="聊天室成员">{[me,...members].map(member=><span key={member.id}>
        <Face member={member}/><span className="qj-circle-person-name" title={member.name}>{member.name}</span>
      </span>)}</div>
      <button type="button" ref={trayFocus} className="qj-icon" data-circle-tray-button aria-label="回复模式"
        aria-haspopup="true" aria-expanded={tray==='modes'} onClick={()=>toggleTray('modes')}><IconMore size={20}/></button>
      {tray==='modes'&&<section className="qj-circle-modes" data-circle-tray role="radiogroup" aria-label="回复模式选项">
        <strong>回复模式</strong>
        {replyModes.map(mode=><button key={mode.id} type="button" className="qj-circle-mode" role="radio" aria-checked={prefs.mode===mode.id}
          onKeyDown={event=>{
            if(!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key))return
            event.preventDefault()
            const next=(replyModes.findIndex(row=>row.id===mode.id)+(event.key==='ArrowUp'||event.key==='ArrowLeft'?2:1))%replyModes.length
            savePrefs({...prefs,mode:replyModes[next].id})
            event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('.qj-circle-mode')[next]?.focus()
          }}
          onClick={()=>{savePrefs({...prefs,mode:mode.id});dismissTray(true)}}>
          <span>{mode.title}<small>{mode.description}</small></span>{prefs.mode===mode.id&&<IconCheck size={16}/>}
        </button>)}
      </section>}
      <PaperHeaderPrint slot="circle-chat"/>
    </header>
    <FishRoundStatus conversationId={toolConversationId}/>
    <div className="qj-circle-messages" ref={log} role="log" aria-label="群聊消息" {...scrolling.events}>
      <div className="qj-circle-entries" ref={entries}>
        {frozenPage?<FrozenChatPage page={frozenPage} group older={()=>void openFrozenGroup(Math.max(0,frozenPage.start-40))} newer={()=>void openFrozenGroup(frozenPage.start+40)} latest={jumpLatestGroup}/>:<>
        {!messages.length&&!frozenCount&&<p className="qj-circle-chat-empty">打个招呼吧。</p>}
        {frozenCount>0&&historyStart===0&&<button type="button" className="qj-action qj-circle-load-older" onClick={()=>void openFrozenGroup(Math.max(0,frozenCount-40))}>加载更早消息（冻结 {frozenCount} 条）</button>}
        {historyStart>0&&<button type="button" className="qj-action qj-circle-load-older" onClick={loadOlderGroup}>加载更早消息（还有 {historyStart} 条）</button>}
        {visibleMessages.map((row,i)=>{
          const member=row.authorId===null?me:memberById.get(row.authorId)||{id:'',name:row.authorName}
          const tools=showToolCalls&&row.authorId?callsForReply(toolsByMessage.get(row.id)||[],toolConversationId,row.authorId,row.id,row.id):[]
          const stickerSources=row.authorId===null?libraryStickerSources:authorStickerSources.get(row.authorId)
          const queuedStatus=row.authorId===null?queueJobs.find(job=>job.userMessageId===row.id)?.status:undefined
          const isLiveRow=live?.messageId===row.id
          const rowText=isLiveRow?live.text:row.text
          const rowReasoning=isLiveRow?live.reasoning:row.reasoning
          const attachments=circleAttachments(row)
          const voiceBars=attachments.filter(a=>a.type.startsWith('audio/')&&a.assetId).map((a,index)=>
            <VoiceMessage key={a.assetId||index} transcript={a.voiceTranscript} transcriptAfter={row.authorId!==null}
              recognitionFailure={row.authorId===null?a.voiceRecognitionFailure as never:undefined}
              src={localAttachmentUrl(chatMediaPath(a.assetId!))}/>)
          const photos=attachments.filter(a=>a.type.startsWith('image/')&&a.assetId&&!a.sticker)
          const stickerImages=attachments.filter(a=>a.type.startsWith('image/')&&a.assetId&&a.sticker)
          const fileRows=attachments.filter(a=>!a.type.startsWith('image/')&&!a.type.startsWith('audio/'))
          // 群私气泡一致：助手普通文本也走 RichText Markdown（第一批
          // MessageBubbleMenu/RichText 共用），用户文本原文+表情图。
          const assistantBody=row.authorId!==null&&rowText
            ?<SugarJarScopeContext.Provider value={{assistantId:row.authorId,conversationId:toolConversationId,messageId:row.id,authorName:row.authorName,source:'group'}}>
              <TagletMessageText text={rowText} resolutions={row.tagletChoices} streaming={isLiveRow}
                disabled={Boolean(selected)}
                onChoose={(blockKey,resolution,sendText)=>chooseGroupTaglet(row,blockKey,resolution,sendText)}
                renderText={segment=><RichText text={segment} previewHtml stickerSources={stickerSources} softWrap/>}/>
              </SugarJarScopeContext.Provider>:null
          const userParts=row.authorId===null?groupStickerParts(rowText,stickerSources):[]
          const userBody=row.authorId===null&&rowText
            ?userParts.map((part,index)=>typeof part==='string'?part
              :<img key={index} className="qj-chat-sticker" src={part.src} alt={part.alt} loading="lazy" referrerPolicy="no-referrer"/>):null
          // 本地 blob 附件不 lazy：占位图零尺寸时浏览器会一直推迟加载，
          // 跟随最新滚动又把它顶出视口，贴纸就永远空白。
          const attachedStickers=stickerImages.map(a=>
            <img key={a.assetId} className="qj-chat-sticker" src={localAttachmentUrl(chatMediaPath(a.assetId!))} alt="图片表情" decoding="async"/>)
          const bare=row.authorId===null&&!attachments.length&&userParts.every(part=>typeof part!=='string'||!part.trim()||emojiOnly.test(part.trim()))
          const bubbleContent=<>
            {showReasoning&&rowReasoning&&<MessageReasoning source={rowReasoning} durationLabel={reasoningDurationLabel({reasoningMs:row.reasoningMs},showReasoningDuration)||undefined} autoTranslate={autoTranslateReasoning&&!isLiveRow} onTranslate={onTranslateReasoning}/>}
            {tools.length>0&&<MessageToolTrace calls={tools}/>}
            {assistantBody||userBody}
            {voiceBars.length>0&&<div className="qj-bubble-voices">{voiceBars}</div>}
            {attachedStickers}
            {fileRows.map((a,index)=><span key={index} className="qj-circle-file"><IconFile size={14}/>{a.name}</span>)}
          </>
          const hasBubble=Boolean(rowText||voiceBars.length||attachedStickers.length||fileRows.length||tools.length||(showReasoning&&rowReasoning))
          return <Fragment key={row.id}>
            {(i===0||Date.parse(row.at)-Date.parse(visibleMessages[i-1].at)>=5*60000||circleDay(new Date(row.at))!==circleDay(new Date(visibleMessages[i-1].at)))&&
              <time className="qj-circle-message-time" dateTime={row.at}>{chatTime(row.at)}</time>}
            <article data-message-id={row.id} className={'qj-circle-message'+(row.authorId===null?' is-mine':'')+(selected?' selecting':'')}
              onPointerDown={event=>{
                if(event.button!==0||selected||(event.target as Element).closest('button,input,textarea,summary'))return
                stopHold();suppressPhoto.current=false
                hold.current={x:event.clientX,y:event.clientY,timer:setTimeout(()=>{hold.current=null;suppressPhoto.current=true;openGroupMenu(row,event.target as HTMLElement)},500)}
              }}
              onPointerMove={event=>{const start=hold.current;if(start&&Math.hypot(event.clientX-start.x,event.clientY-start.y)>10){suppressPhoto.current=true;stopHold()}}}
              onPointerUp={stopHold} onPointerCancel={stopHold} onPointerLeave={stopHold}
              onContextMenu={event=>{if(!selected){event.preventDefault();stopHold();suppressPhoto.current=true;openGroupMenu(row,event.target as HTMLElement)}}}
              onClickCapture={event=>{if(selected&&!(event.target as Element).closest('.qj-circle-select')){event.preventDefault();event.stopPropagation();toggleSelected(row.id)}}}
              onClick={event=>{
                // 点一下气泡切换操作栏；长按刚触发/拖动滚动后的 click 不算点按。
                if(selected||suppressPhoto.current)return
                const target=event.target as HTMLElement
                if(target.closest('.qj-circle-face,button,input,textarea,select,summary,a,[role="button"],[data-chat-photo-open],.qj-bubble-menu,.reasoning,iframe'))return
                if(messageAction===row.id&&!window.getSelection()?.toString())setMessageAction('')
                else openGroupMenu(row,target)
              }}>
              {selected&&<input className="qj-circle-select" type="checkbox" checked={selected.includes(row.id)} aria-label={'选择消息：'+(row.text.slice(0,25)||'图片')}
                onClick={event=>{event.stopPropagation();toggleSelected(row.id)}} readOnly/>}
              <Face member={member} theme={avatarFrameTheme} round={avatarFrameRound} mine={row.authorId===null}/><div><small>{member.name}</small>
                {row.quote&&<button type="button" className="qj-quote-block" aria-label={'引用：'+row.quote.text.slice(0,40)+'，点按跳回原处'} onClick={event=>{event.stopPropagation();jumpToGroupQuote(row.quote!)}}><b>{row.quote.authorName}</b><i>{row.quote.text}</i></button>}
                {hasBubble&&(row.authorId!==null||tools.length||voiceBars.length||fileRows.length
                  ?<div className={'qj-circle-bubble'+(tools.length?' qj-circle-tool-bubble':'')}>{bubbleContent}</div>
                  :<p data-circle-bare={bare||undefined}>{bubbleContent}</p>)}
                {photos.map(a=><img key={a.assetId} className="qj-circle-chat-image" data-chat-photo-open="" role="button" aria-haspopup="dialog" tabIndex={0}
                  draggable={false} src={localAttachmentUrl(chatMediaPath(a.assetId!))} alt={a.name||'聊天图片'}
                  onClick={event=>{if(suppressPhoto.current&&event.detail!==0){suppressPhoto.current=false;return}event.currentTarget.focus({preventScroll:true});setChatPhoto({alt:a.name||'聊天图片',sources:[chatMediaPath(a.assetId!)],localOnly:true})}}
                  onKeyDown={event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();event.currentTarget.click()}}}/>)}
                {(queuedStatus==='pending'||queuedStatus==='needs_review')&&<small className="qj-circle-queued" role="status">{queuedStatus==='needs_review'?'等待确认':'已排队'}</small>}
                {row.incomplete&&row.authorId&&messages.at(-1)?.id===row.id&&!busy&&
                  <div className="qj-continue-row"><button type="button" className="qj-continue-button"
                    onClick={event=>{event.stopPropagation();void rerunGroup(row,'continue')}}>继续生成</button></div>}
                {messageVersionCount(row)>1&&<div className="qj-version-row" aria-label="消息版本">
                  <button type="button" className="qj-icon" aria-label="上一版" disabled={isLiveRow||busy||messageVersionIndex(row)<=0}
                    onClick={event=>{event.stopPropagation();saveHistory(old=>old.map(item=>item.id===row.id?switchMessageVersion(item,messageVersionIndex(item)-1):item))}}><IconBack size={12}/></button>
                  <span>{messageVersionIndex(row)+1}/{messageVersionCount(row)}</span>
                  <button type="button" className="qj-icon" aria-label="下一版" disabled={isLiveRow||busy||messageVersionIndex(row)>=messageVersionCount(row)-1}
                    onClick={event=>{event.stopPropagation();saveHistory(old=>old.map(item=>item.id===row.id?switchMessageVersion(item,messageVersionIndex(item)+1):item))}}><IconChevronRight size={12}/></button>
                </div>}
                {messageAction===row.id&&!selected&&(() => {
                  const plain=row.authorId===null?row.text:stripTagletCards(row.text)
                  const items:BubbleMenuItem[]=[]
                  if(plain.trim())items.push({id:'quote',label:'引用',icon:<IconQuote size={20}/>,onClick:()=>quoteGroup(row)})
                  if(plain.trim())items.push({id:'favorite',label:'收藏',icon:<IconStar size={20}/>,onClick:()=>favoriteGroup(row)})
                  if(plain.trim())items.push({id:'copy',label:'复制',icon:<IconCopy size={20}/>,onClick:()=>{setMessageAction('');void writeClipboardText(actionSelectedText||plain).then(ok=>{setNotice(ok?'已复制':'没能复制，请重试');if(!ok)recordUserNotice('没能复制，请重试','短暂提示 · 群聊复制')})}})
                  if(row.text.trim()&&queuedStatus!=='running')items.push({id:'edit',label:'编辑',icon:<IconEdit size={20}/>,onClick:()=>{setMessageAction('');setMessageEdit(row)}})
                  items.push({id:'select',label:'多选',icon:<IconList size={20}/>,onClick:()=>{setMessageAction('');setSelected([row.id])}})
                  if(reply&&row.authorId&&messages.slice(Math.max(0,messages.findIndex(item=>item.id===row.id)-18),messages.findIndex(item=>item.id===row.id)).some(item=>item.authorId===null))
                    items.push({id:'regenerate',label:'重生成',icon:<IconRefresh size={20}/>,disabled:busy,onClick:()=>{setMessageAction('');void rerunGroup(row,'regenerate')}})
                  if(queuedStatus==='pending'||queuedStatus==='needs_review')items.push({id:'cancel-queued',label:'撤回排队',icon:<IconTrash size={20}/>,danger:true,onClick:()=>{setMessageAction('');void removeMessages([row.id])}})
                  if(queuedStatus==='needs_review')items.push({id:'confirm-batch',label:'整批发送',icon:<IconRefresh size={20}/>,disabled:busy,onClick:()=>{setMessageAction('');persistQueue(queueRef.current.map(job=>job.status==='needs_review'?{...job,status:'pending' as const}:job));pumpQueue()}})
                  if(!queuedStatus)items.push({id:'delete',label:'删除',icon:<IconTrash size={20}/>,danger:true,onClick:()=>{setMessageAction('');void removeMessages([row.id])}})
                  return <MessageBubbleMenu items={items} mine={row.authorId===null}/>
                })()}
              </div>
            </article>
          </Fragment>
        })}
        {live&&!messages.some(row=>row.id===live.messageId)&&
          (live.text||live.reasoning||liveCalls.length
          ?<article className="qj-circle-message" data-message-id={live.messageId}>
            <Face member={live.member} theme={avatarFrameTheme} round={avatarFrameRound}/>
            <div><small>{live.member.name}</small><div className={'qj-circle-bubble'+(liveCalls.length?' qj-circle-tool-bubble':'')}>
              {showReasoning&&live.reasoning&&<MessageReasoning source={live.reasoning}/>}
              {liveCalls.length>0&&<MessageToolTrace calls={liveCalls}/>}
              {live.text&&<SugarJarScopeContext.Provider value={{assistantId:live.member.id,conversationId:toolConversationId,messageId:live.messageId,authorName:live.member.name,source:'group',canFavorite:false}}>
                <TagletMessageText text={live.text} streaming disabled
                  renderText={segment=><RichText text={segment} previewHtml stickerSources={authorStickerSources.get(live.member.id)} softWrap/>}/>
                </SugarJarScopeContext.Provider>}
            </div></div>
          </article>
          :<ChatWaitingIndicator className="qj-circle-typing" label={live.member.name+'正在回复'}/>)}
        {historyEnd<messages.length&&<button type="button" className="qj-action qj-circle-load-older" onClick={loadNewerGroup}>加载更新消息</button>}</>}
      </div>
    </div>
    {groupError&&<small className="qj-circle-chat-error" role="alert">{groupError}</small>}
    {notice&&<small className="qj-circle-chat-error" role="status">{notice}</small>}
    {albumImage&&<div className="qj-select-bar" aria-label="选择存入哪位助手的相册">
      {members.map(member=><button key={member.id} type="button" onClick={()=>void saveGroupAlbum(member.id,albumImage)}>{member.name}的相册</button>)}
      <button type="button" onClick={()=>setAlbumImage(null)}><IconClose size={15}/>取消</button>
    </div>}
    {selected?<div className="qj-select-bar" aria-label="多选操作">
      <button type="button" disabled={!selected.length} onClick={()=>setPosterOpen(true)}><IconShare size={15}/>合并转发</button>
      <button type="button" disabled={!selected.length} onClick={()=>void removeMessages(selected)}><IconTrash size={15}/>删除</button>
      <button type="button" onClick={()=>setSelected(null)}><IconClose size={15}/>关闭</button>
    </div>:null}<div className="qj-circle-compose" hidden={!!selected}>
      {(!following||historyPage)&&<button type="button" className="qj-icon qj-circle-latest" aria-label="回到最新" onClick={jumpLatestGroup}><IconArrowBottom size={15}/></button>}
      {tray==='emoji'&&<div className="qj-circle-compose-tray" data-circle-tray><EmojiPicker onClose={()=>dismissTray()} onEmoji={insertDraft} onSticker={url=>void addGroupSticker(url)}/></div>}
      <input ref={cameraPicker} hidden type="file" accept="image/*" capture="environment" aria-label="群聊拍照" onChange={event=>{
        const files=Array.from(event.currentTarget.files||[]);event.currentTarget.value=''
        if(files.length)void pickGroupFiles(files)
      }}/>
      <input ref={imagePicker} hidden type="file" multiple aria-label="选择群聊图片" accept="image/*" onChange={event=>{
        const files=Array.from(event.currentTarget.files||[]);event.currentTarget.value=''
        if(files.length)void pickGroupFiles(files)
      }}/>
      <input ref={filePicker} hidden type="file" multiple aria-label="选择群聊文件" onChange={event=>{
        const files=Array.from(event.currentTarget.files||[]);event.currentTarget.value=''
        if(files.length)void pickGroupFiles(files)
      }}/>
      {groupAttachments.length>0&&<div className="qj-attachment-list" aria-label="待发送附件">
        {groupAttachments.map((a,index)=><ChatDraftAttachment key={(a.assetId||a.name)+index}
          name={a.sticker?'图片表情':a.name}
          src={a.type.startsWith('image/')?(a.dataUrl||a.preview||(a.assetId?localAttachmentUrl(chatMediaPath(a.assetId)):undefined)):undefined}
          removeLabel={'移除待发送附件：'+a.name} disabled={readingMedia}
          onRemove={()=>setGroupAttachments(old=>old.filter((_,j)=>j!==index))}/>)}
      </div>}
      {pendingQuote&&<div className="qj-quote-bar" role="note" aria-label="正在引用">
        <span><b>{pendingQuote.authorName}</b><i>{pendingQuote.text}</i></span>
        <button type="button" className="qj-icon" aria-label="取消引用" onClick={()=>setPendingQuote(null)}><IconClose size={15}/></button>
      </div>}
      {tray==='voice'?<ComposerVoiceRecorder onClose={()=>dismissTray()} onTranscribe={transcribe}
        onSend={file=>sendGroupVoice(file)}
        onUse={text=>insertDraft((groupDraft?'\n':'')+text)}/>:<div className="qj-composer">
        <PaperFooterPrint slot="circle-chat"/>
        <div className="qj-compose-box">
          <ExpandableTextarea textareaRef={field} className="qj-compose-input" value={groupDraft} rows={3}
            placeholder="输入消息…" aria-label="群聊消息" aria-autocomplete="list"
            aria-controls={mentionOpen?mentionListId:undefined} aria-activedescendant={mentionOpen?mentionListId+'-'+selectedMention:undefined}
            onChange={e=>{dismissedMention.current=null;setGroupDraft(e.target.value);setMentionIndex(0);syncMention(e.currentTarget)}}
            onClick={e=>{dismissedMention.current=null;syncMention(e.currentTarget)}} onSelect={e=>{if(e.currentTarget.selectionStart!==mentionCaret)syncMention(e.currentTarget)}}
            onBlur={e=>{if(!(e.relatedTarget instanceof Element&&e.relatedTarget.closest('.qj-circle-mention')))setMentionCaret(null)}}
            {...ime.fieldEvents} onCompositionEnd={e=>{ime.fieldEvents.onCompositionEnd(e);syncMention(e.currentTarget)}}
            onKeyDown={e=>{
              if(mentionOpen&&!ime.active&&!e.nativeEvent.isComposing&&e.keyCode!==229){
                if(e.key==='Escape'){e.preventDefault();dismissedMention.current=e.currentTarget.selectionStart;setMentionCaret(null);return}
                if(e.key==='ArrowDown'||e.key==='ArrowUp'){
                  e.preventDefault()
                  setMentionIndex((selectedMention+mentionMatches.length+(e.key==='ArrowDown'?1:-1))%mentionMatches.length)
                  return
                }
                if(e.key==='Tab'&&!e.shiftKey){
                  e.preventDefault();chooseMention(mentionMatches[selectedMention].alias);return
                }
              }
            }}/>
          {mentionOpen&&<div className="qj-circle-mention" id={mentionListId} role="listbox" aria-label="选择要点名的助手">
            {mentionMatches.map((member,index)=><button type="button" role="option" tabIndex={-1} id={mentionListId+'-'+index}
              data-icon-action="" key={member.id} aria-selected={index===selectedMention}
              onPointerDown={ime.preserveFocus} onClick={()=>chooseMention(member.alias)}>＠{member.alias}</button>)}
          </div>}
          <div className="qj-compose-actions">
            <div className="qj-compose-spacer"/>
            {onOpenSearch&&<button type="button" className="qj-icon" data-circle-tray-button aria-label="搜历史" title="搜历史" onClick={()=>{if(canSwitchTray()){setTray(null);onOpenSearch()}}}><IconSearch size={18}/></button>}
            <ChatNotebookButton panelHost={()=>notebookHost.current}
              open={tray==='notebook'} onOpenChange={open=>{if(open){onCloseSearch?.();setTray('notebook');setMentionCaret(null)}else setTray(current=>current==='notebook'?null:current)}}
              insert={(text,inline)=>{setGroupDraft(current=>inline?current+text:[current,text].filter(Boolean).join('\n'));requestAnimationFrame(()=>field.current?.focus({preventScroll:true}))}}/>
            <button type="button" className="qj-icon" data-circle-tray-button aria-label="表情" aria-expanded={tray==='emoji'} onClick={()=>toggleTray('emoji')}><IconEmoji size={19}/></button>
            <button type="button" className="qj-icon" data-circle-tray-button aria-label="语音条" onClick={()=>toggleTray('voice')}><IconMic size={19}/></button>
            <button type="button" className="qj-icon" data-circle-tray-button aria-label="拍照" disabled={readingMedia||groupAttachments.length>=8} onClick={()=>{if(canSwitchTray()){setTray(null);onCloseSearch?.();cameraPicker.current?.click()}}}><IconCamera size={18}/></button>
            <button type="button" className="qj-icon" data-circle-tray-button aria-label="添加图片或动图" disabled={readingMedia||groupAttachments.length>=8} onClick={()=>{if(canSwitchTray()){setTray(null);onCloseSearch?.();imagePicker.current?.click()}}}><IconPhoto size={18}/></button>
            <button type="button" className="qj-icon" data-circle-tray-button aria-label="添加文件" disabled={readingMedia||groupAttachments.length>=8} onClick={()=>{if(canSwitchTray()){setTray(null);onCloseSearch?.();filePicker.current?.click()}}}><IconFile size={18}/></button>
            {busy&&<button type="button" className="qj-send qj-stop" data-circle-tray-button aria-label="停止生成" onClick={stopGroupReply}><IconStop size={16}/></button>}
            <button type="button" className="qj-send" data-circle-tray-button aria-label="发送群聊消息" disabled={readingMedia||(!groupDraft.trim()&&!ime.active&&!groupAttachments.length)||!members.length} onPointerDown={ime.preserveFocus} onClick={()=>void sendGroup()}><IconSend size={17}/></button>
          </div>
        </div>
        <div ref={notebookHost}/>
      </div>}
    </div>
  </section>
}
