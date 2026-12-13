import {CIRCLE_CHAT_KEY} from './circleMemory.mjs'
import {MessageActionBar} from './MessageActionBar'
import {MessageEditDialog} from './MessageEditDialog'
import {ChatPoster} from './ChatPoster'
import {ChatDraftAttachment} from './ChatDraftAttachment'
import {writeClipboardText} from './nativeSystem.mjs'
import {addAlbumPhoto,ALBUM_LIMIT} from './albumStore.mjs'
import {cleanupMessageText} from './messageCleanup.mjs'
import {MessageToolTrace} from './MessageToolTrace'
import {callsForReply,useToolCalls} from './toolCalls'
import {ChatPhotoViewer,type ChatPhotoView} from './ChatPhotoViewer'
import {ChatWaitingIndicator} from './ChatWaitingIndicator'
import {useEffect,useId,useLayoutEffect,useMemo,useRef,useState,Fragment} from 'react'
import {ExpandableTextarea} from './ExpandableTextarea'
import {IconArrowBottom,IconBack,IconCheck,IconClose,IconEmoji,IconMic,IconCalendar,IconExpand,IconChevronRight,IconEdit,IconGamepad,IconHeart,IconLock,IconMore,IconPhoto,IconPlus,IconSend,IconShare,IconTrash,IconCamera} from './icons'
import {createPortal} from 'react-dom'
import {ChatNotebookButton} from './ChatNotebook'
import {useDialogLayer} from './useDialogLayer'
import type {CSSProperties,ReactNode} from 'react'
import {EmojiPicker} from './EmojiPicker'
import {groupStickerParts} from './chatStickerDisplay.mjs'
import {stickerAttachment} from './imageStickers'
import {persistChatMedia,readChatImage} from './chatAttachment'
import {localHandle,localAttachmentUrl} from './localBackend.mjs'
import {ComposerVoiceRecorder} from './ComposerVoiceRecorder'
import {observeComposerSize} from './composerSizing'
import {useChatComposerIme} from './useChatComposerIme'
import {useChatBottomFollow} from './useChatBottomFollow'
import {pushBackHandler} from './backStack.mjs'
import {circleMentionAt,circleMentions,circleReplyPrefs,circleReplyTargets,circleMentionFollowUps} from './circleReplyModes.mjs'
import {circleReplyHint} from './circleReply.mjs'
import {PaperPanel} from './WindowHome'
import {PaperFooterPrint,PaperHeaderPrint} from './PaperHeaderPrint'
import {confirmDialog} from './uiDialog'
import {assetUrl} from './apiBase.mjs'
import {circleDay,circleMonth,circleMonthDays} from './circleDates.mjs'
import {PULSE_POSTS,PULSE_SURFACE_EVENT,notifyPulseSurfaceChanged,readPulseSurface} from './pulseSurfaces.mjs'
import './CompanionCircle.css'

// Keep standalone pictographs visually attached to the sender, not to an empty stitched bubble.
const emojiOnly=/^@?\s*(?:(?:[#*0-9]\uFE0F?\u20E3|\p{Extended_Pictographic}|\p{Regional_Indicator})(?:[\uFE0E\uFE0F]|\p{Emoji_Modifier}|[\u{E0020}-\u{E007F}])*[\s\u200D]*)+$/u

const POSTS=PULSE_POSTS
const TODOS='ai-home.companionCircle.todos.v1'

const COVER='ai-home.companionCircle.cover.v1'
const SEEN='ai-home.companionCircle.seen.v1'
type Member={id:string;name:string;avatar?:string}
type Post={id:string;at:string;text:string;audience:string|null;assistantId?:string;visibility?:'public'|'private';liked?:boolean;comments?:string[];photo?:string;assistantLikes?:string[];assistantComments?:Array<{assistantId:string;text:string}>}
type Todo={id:string;day:string;text:string;done:boolean}
export type CircleMessage={id:string;at:string;authorId:string|null;authorName:string;text:string;stickerId?:string;imageId?:string}
export type CircleReply=(target:string,history:CircleMessage[],signal:AbortSignal,binding:{conversationId:string;messageId:string})=>Promise<string>
const id=()=>globalThis.crypto?.randomUUID?.()||Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)
const iso=()=>new Date().toISOString()
const dateTime=(at:string)=>new Date(at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})
const imageType=/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/
function readCover(){
  try{const cover=localStorage.getItem(COVER)||'';return imageType.test(cover)?cover:''}catch{return ''}
}
function readSeen():Set<string>{
  try{
    const seen:unknown=JSON.parse(localStorage.getItem(SEEN)||'[]')
    return new Set(Array.isArray(seen)?seen.filter((value):value is string=>typeof value==='string'):[])
  }catch{return new Set()}
}
const isPost=(x:Post)=>typeof x.at==='string'&&typeof x.text==='string'&&(x.audience===null||typeof x.audience==='string')
export function readUnreadMoments(assistantIds:readonly string[]){
  try{
    const posts:unknown=JSON.parse(localStorage.getItem(POSTS)||'[]')
    if(!Array.isArray(posts))return false
    const seen=readSeen(), people=new Set(assistantIds)
    return posts.some(row=>row&&typeof row.id==='string'&&isPost(row)&&people.has(row.assistantId)&&!seen.has(row.id))
  }catch{return false}
}
const isTodo=(x:Todo)=>typeof x.day==='string'&&typeof x.text==='string'&&typeof x.done==='boolean'
const validChatMediaId=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9-]{36}$/i.test(value)
const chatMediaPath=(id:string)=>'/api/attachments/'+id
const isMessage=(x:CircleMessage)=>typeof x.at==='string'&&typeof x.text==='string'&&typeof x.authorName==='string'&&(x.authorId===null||typeof x.authorId==='string')

function useRows<T extends {id:string}>(key:string,validate:(row:T)=>boolean,onError:(message:string)=>void,active=true){
  function read():T[]{
    const entries=JSON.parse(localStorage.getItem(key)||'[]')
    if(!Array.isArray(entries))throw Error('Invalid circle data')
    return entries.filter((item):item is T=>item&&typeof item.id==='string'&&validate(item))
  }
  const [rows,setRows]=useState(()=>{try{return active?read():[]}catch{return []}})
  useEffect(()=>{
    if(!active||key!==POSTS)return
    const refresh=()=>{try{setRows(read())}catch{/* keep last valid rows */}}
    window.addEventListener(PULSE_SURFACE_EVENT,refresh);window.addEventListener('storage',refresh)
    return ()=>{window.removeEventListener(PULSE_SURFACE_EVENT,refresh);window.removeEventListener('storage',refresh)}
  },[key,active])
  function update(transform:(before:T[])=>T[]){
    try{
      const next=transform(read())
      localStorage.setItem(key,JSON.stringify(next))
      setRows(next)
      return true
    }catch{onError('这台设备未能保存内容，原有记录没有更改。');return false}
  }
  return [rows,update] as const
}

async function compressPhoto(file:File){
  if(!/^image\/(jpeg|png|webp|gif|avif|heic|heif)$/.test(file.type)||file.size>15*1024*1024)throw Error()
  const url=URL.createObjectURL(file)
  try{
    const img=new Image()
    img.src=url
    await img.decode()
    const ratio=Math.min(1,900/Math.max(img.naturalWidth,img.naturalHeight))
    const canvas=document.createElement('canvas')
    canvas.width=Math.max(1,Math.round(img.naturalWidth*ratio))
    canvas.height=Math.max(1,Math.round(img.naturalHeight*ratio))
    const ctx=canvas.getContext('2d',{alpha:false})
    if(!ctx)throw Error()
    ctx.drawImage(img,0,0,canvas.width,canvas.height)
    const result=canvas.toDataURL('image/jpeg',.82)
    if(!imageType.test(result))throw Error()
    return result
  }finally{URL.revokeObjectURL(url)}
}

function Face({member}:{member:Member}){
  return <span className="qj-circle-face" aria-hidden="true">{member.avatar?<img src={assetUrl(member.avatar)} alt=""/>:Array.from(member.name)[0]||'·'}</span>
}

type MomentsQuickAccess={scrapbook:boolean;style:CSSProperties;render:()=>ReactNode}

function MomentsPanel({onBack,toolbar,children,quickAccess}:{onBack:()=>void;toolbar:ReactNode;children:ReactNode;quickAccess?:MomentsQuickAccess}){
  const dialog=useRef<HTMLElement>(null)
  useDialogLayer(dialog,onBack,{initialFocus:'.qj-paper-close',overlaySelector:'.qj-moments-overlay'})
  return createPortal(<div className="qj-dialog-overlay qj-moments-overlay" onClick={event=>{
    if(event.currentTarget===event.target)onBack()
  }}>
    <section ref={dialog} className="qj-moments-page qj-quick-surface" data-scrapbook={quickAccess?.scrapbook||undefined} style={quickAccess?.style} role="dialog" aria-modal="true" aria-label="朋友圈" tabIndex={-1}>
      <header className="qj-moments-top">
        <button type="button" className="qj-icon qj-paper-close" aria-label="返回" onClick={onBack}><IconBack size={18}/></button>
        <strong>朋友圈</strong>{toolbar}
        <PaperHeaderPrint slot="moments"/>
      </header>
      <PaperFooterPrint slot="moments"/>
      <div className="qj-moments-scroll">{children}</div>
      {quickAccess?.render()}
    </section>
  </div>,document.body)
}

function MomentReactions({post,identities,userName}:{post:Post;identities:Map<string,Member>;userName:string}){
  const likes=[
    ...(post.liked?[userName]:[]),
    ...[...new Set(Array.isArray(post.assistantLikes)?post.assistantLikes:[])].flatMap(id=>identities.get(id)?.name?[identities.get(id)!.name]:[]),
  ]
  const userComments=Array.isArray(post.comments)?post.comments.filter(value=>typeof value==='string'):[]
  const assistantComments=Array.isArray(post.assistantComments)?post.assistantComments.filter(row=>row&&identities.has(row.assistantId)&&typeof row.text==='string'):[]
  if(!likes.length&&!userComments.length&&!assistantComments.length)return null
  return <div className="qj-moments-reactions">
    {!!likes.length&&<p className="qj-moments-likes" aria-label="已点赞的人"><IconHeart size={14}/>{likes.join('、')}</p>}
    {!!(userComments.length||assistantComments.length)&&<ul className="qj-circle-comments">
      {userComments.map((value,i)=><li key={'user-'+i}><strong>{userName}：</strong>{value}</li>)}
      {assistantComments.map((value,i)=><li key={value.assistantId+'-'+i}><strong>{identities.get(value.assistantId)?.name}：</strong>{value.text}</li>)}
    </ul>}
  </div>
}

function MiniCalendar({todos,onOpen}:{todos:Todo[];onOpen:()=>void}){
  const now=new Date()
  const today=circleDay(now)
  const openDays=new Set(todos.filter(row=>!row.done).map(row=>row.day))
  const todayTodos=todos.filter(row=>row.day===today&&!row.done)
  return <button type="button" className="qj-circle-mini-calendar" aria-label="放大小日历" aria-haspopup="dialog" onClick={onOpen}>
    <span className="qj-circle-mini-title"><b>{now.getMonth()+1}月</b><IconExpand size={13}/></span>
    <span className="qj-circle-mini-grid" aria-hidden="true">
      {Array.from('一二三四五六日').map(day=><small key={day}>{day}</small>)}
      {circleMonthDays(circleMonth(now)).map((day,i)=><span key={day||i} data-today={day===today||undefined}
        data-todo={day&&openDays.has(day)||undefined}>{day?Number(day.slice(-2)):''}</span>)}
    </span>
    <span className="qj-circle-mini-today">今日待办 · {todayTodos.length?todayTodos[0].text+(todayTodos.length>1?' 等 '+todayTodos.length+' 项':''):'暂无'}</span>
  </button>
}

function CircleCalendar({todos,save}:{todos:Todo[];save:(change:(old:Todo[])=>Todo[])=>boolean}){
  const today=circleDay()
  const [month,setMonth]=useState(()=>circleMonth(new Date()))
  const [selected,setSelected]=useState(today)
  const [draft,setDraft]=useState('')
  const dayTodos=todos.filter(row=>row.day===selected)
  const openDays=new Set(todos.filter(row=>!row.done).map(row=>row.day))
  function changeMonth(offset:number){
    const next=circleMonth(month,offset)
    const first=circleDay(next)
    setMonth(next);setSelected(today.startsWith(first.slice(0,7))?today:first)
  }
  return <section className="qj-circle-calendar qj-panel" aria-label="小日历">
    <header>
      <strong><IconCalendar size={15}/>{month.toLocaleDateString('zh-CN',{year:'numeric',month:'long'})}</strong>
      <div className="qj-circle-actions">
        <button type="button" className="qj-icon" aria-label="上个月" onClick={()=>changeMonth(-1)}><IconBack size={15}/></button>
        <button type="button" className="qj-action" onClick={()=>{setMonth(circleMonth(new Date()));setSelected(today)}}>今天</button>
        <button type="button" className="qj-icon" aria-label="下个月" onClick={()=>changeMonth(1)}><IconChevronRight size={15}/></button>
      </div>
    </header>
    <div className="qj-circle-calendar-grid">
      {Array.from('一二三四五六日').map(day=><span key={day}>{day}</span>)}
      {circleMonthDays(month).map((day,i)=>day
        ? <button key={day} type="button" className="qj-action" aria-label={day+(openDays.has(day)?' 有待办':'')} aria-pressed={selected===day} aria-current={day===today?'date':undefined} onClick={()=>setSelected(day)}>
          {Number(day.slice(-2))}{openDays.has(day)&&<i aria-hidden="true"/>}
        </button>
        : <span key={i}/>)}
    </div>
    <div className="qj-circle-todos">
      <small>{Number(selected.slice(5,7))}月{Number(selected.slice(8))}日 · {dayTodos.filter(row=>!row.done).length} 项待办</small>
      {dayTodos.map(row=><div className="qj-circle-todo" key={row.id}>
        <label><input type="checkbox" checked={row.done} onChange={()=>save(old=>old.map(item=>item.id===row.id?{...item,done:!item.done}:item))}/><span>{row.text}</span></label>
        <button type="button" className="qj-icon" aria-label={'删除待办：'+row.text} onClick={()=>save(old=>old.filter(item=>item.id!==row.id))}><IconTrash size={15}/></button>
      </div>)}
      <form className="qj-circle-inline" onSubmit={event=>{
        event.preventDefault()
        const text=draft.trim()
        if(text&&save(old=>[...old,{id:id(),day:selected,text,done:false}]))setDraft('')
      }}>
        <input aria-label="添加待办" placeholder="记一件待办…" value={draft} maxLength={120} onChange={e=>setDraft(e.target.value)}/>
        <button type="submit" className="qj-icon" aria-label="保存待办" disabled={!draft.trim()}><IconPlus size={17}/></button>
      </form>
    </div>
  </section>
}

export function PhoneCalendar({assistants}:{assistants:Member[]}){
  const [error,setError]=useState('')
  const [todos,saveTodos]=useRows<Todo>(TODOS,isTodo,setError)
  const [panel,setPanel]=useState<'calendar'|'games'|null>(null)
  const invites=panel==='games'?assistants.slice(0,2).flatMap(member=>{
    const game=readPulseSurface(member.id).game
    return game?[{member,game}]:[]
  }):[]
  function close(){setPanel(null);setError('')}
  return <div className="qj-phone-calendar">
    <MiniCalendar todos={todos} onOpen={()=>setPanel('calendar')}/>
    {panel==='calendar'&&<PaperPanel title="小日历" onClose={close}><CircleCalendar todos={todos} save={saveTodos}/>{error&&<p role="alert">{error}</p>}</PaperPanel>}
    <button type="button" className="qj-action qj-circle-game" onClick={()=>setPanel('games')}><IconGamepad size={17}/>小游戏与自主足迹</button>
    {panel==='games'&&<PaperPanel title="小游戏与自主足迹" onClose={close}>
      {invites.length?invites.map(({member,game})=><article className="qj-circle-post" key={member.id}><Face member={member}/><div><strong>{member.name}</strong><p>{game.text}</p><time dateTime={game.at}>{dateTime(game.at)}</time></div></article>):<p>还没有新的游戏邀约。</p>}
    </PaperPanel>}
  </div>
}

const replyModes=[
  {id:'turn',title:'轮流接话',description:'每条消息一位回复'},
  {id:'sequence',title:'两位依次',description:'第二位能接着第一位说'},
  {id:'mention',title:'仅 @点名',description:'没点名就不抢话'},
] as const
type Tray='modes'|'emoji'|'voice'
function chatTime(at:string){
  const timestamp=new Date(at)
  return (circleDay(timestamp)===circleDay()?'今天 '+timestamp.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}):dateTime(at))
}

export function CompanionCircle({assistants,userAvatar,userName,onMomentPublished,reply,showToolCalls=true,chatOpen,onBack,momentsQuickAccess,transcribe,libraryStickerSources,worldbookStickerSources,initialDraft,onDraftChange,speak}:{
  assistants:Member[];userAvatar?:string;userName?:string;onMomentPublished?:(postId:string)=>void;reply?:CircleReply;showToolCalls?:boolean;chatOpen:boolean;onBack:()=>void;momentsQuickAccess?:MomentsQuickAccess
  libraryStickerSources?:ReadonlySet<string>;worldbookStickerSources?:ReadonlyMap<string,ReadonlySet<string>>
  speak?:(assistantId:string,text:string,signal:AbortSignal)=>Promise<Blob>
  transcribe?:(file:File,signal:AbortSignal)=>Promise<string>;initialDraft?:string;onDraftChange?:(text:string)=>void
}){
  const [error,setError]=useState('')
  const [groupError,setGroupError]=useState('')
  const [posts,savePosts]=useRows<Post>(POSTS,isPost,setError,!chatOpen)
  const members=assistants.slice(0,2)
  const authorStickerSources=useMemo(()=>{
    const scoped=new Map<string,Set<string>>()
    for(const author of assistants.slice(0,2)){
      scoped.set(author.id,new Set([...(libraryStickerSources||[]),...(worldbookStickerSources?.get(author.id)||[])]))
    }
    return scoped
  },[assistants,libraryStickerSources,worldbookStickerSources])
  const groupKey=JSON.stringify(members.map(member=>member.id).sort())
  const toolConversationId='circle:'+groupKey
  const toolCalls=useToolCalls(chatOpen?toolConversationId:'')
  const [history,saveHistory]=useRows<CircleMessage>(CIRCLE_CHAT_KEY+'.'+groupKey,isMessage,setGroupError,chatOpen)
  const prefsKey='ai-home.companionCircle.reply.v1.'+groupKey
  const [prefs,setPrefs]=useState(()=>{
    try{return circleReplyPrefs(JSON.parse(localStorage.getItem(prefsKey)||'null'),members)}
    catch{return circleReplyPrefs(null,members)}
  })
  function savePrefs(next:typeof prefs){
    setPrefs(next)
    try{localStorage.setItem(prefsKey,JSON.stringify(next))}
    catch{setGroupError('回复设置只在本次使用中生效，设备未能保存。')}
  }
  const [panel,setPanel]=useState<'moments'|'post'|'photo'>('moments')
  const [text,setText]=useState('')
  const [momentMode,setMomentMode]=useState<'camera'|'album'|'text'>('text')
  const [audience,setAudience]=useState('')
  const [photo,setPhoto]=useState('')
  const [photoBusy,setPhotoBusy]=useState(false)
  const [cover,setCover]=useState(readCover)
  const [coverBusy,setCoverBusy]=useState(false)
  const [seen,setSeen]=useState(readSeen)
  const [cameraMenu,setCameraMenu]=useState(false)
  const [openPhoto,setOpenPhoto]=useState('')
  const [menu,setMenu]=useState('')
  const [commenting,setCommenting]=useState('')
  const [comment,setComment]=useState('')
  const [groupDraft,setGroupDraft]=useState(initialDraft||'')
  useLayoutEffect(()=>{if(chatOpen)onDraftChange?.(groupDraft)},[chatOpen,groupDraft,onDraftChange])
  const [mentionCaret,setMentionCaret]=useState<number|null>(null)
  const dismissedMention=useRef<number|null>(null)
  const [mentionIndex,setMentionIndex]=useState(0)
  const mentionListId=useId()
  const [chatPhoto,setChatPhoto]=useState<ChatPhotoView|null>(null)
  useEffect(()=>{if(!chatOpen)setChatPhoto(null)},[chatOpen])
  const [groupMedia,setGroupMedia]=useState<(Omit<Awaited<ReturnType<typeof readChatImage>>,'animated'>&{sticker?:boolean})|null>(null)
  const [savingMedia,setSavingMedia]=useState(false),[readingMedia,setReadingMedia]=useState(false)
  const [tray,setTray]=useState<Tray|null>(null)
  const [following,setFollowing]=useState(true)
  const [typing,setTyping]=useState<{member:Member;messageId:string}|null>(null)
  const liveCalls=showToolCalls&&typing?callsForReply(toolCalls,toolConversationId,typing.member.id,typing.messageId,typing.messageId):[]
  const [busy,setBusy]=useState(false)
  const request=useRef<AbortController|null>(null)
  const log=useRef<HTMLDivElement>(null)
  const entries=useRef<HTMLDivElement>(null)
  const field=useRef<HTMLTextAreaElement>(null)
  const imagePicker=useRef<HTMLInputElement>(null)
  const coverPicker=useRef<HTMLInputElement>(null)
  const momentCamera=useRef<HTMLInputElement>(null)
  const momentAlbum=useRef<HTMLInputElement>(null)
  const photoRead=useRef({cover:0,post:0})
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
    if(next.length>4000)return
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
  const activeIds=new Set(members.map(a=>a.id))
  const messages=history.filter(m=>m.authorId===null||activeIds.has(m.authorId))
  const [messageAction,setMessageAction]=useState('')
  const [messageEdit,setMessageEdit]=useState<CircleMessage|null>(null)
  const [selected,setSelected]=useState<string[]|null>(null)
  const [posterOpen,setPosterOpen]=useState(false)
  const [albumImage,setAlbumImage]=useState<{src:string;row:CircleMessage}|null>(null)
  const [notice,setNotice]=useState('')
  const deleteBusy=useRef(false)
  const hold=useRef<{timer:ReturnType<typeof setTimeout>;x:number;y:number}|null>(null)
  const suppressPhoto=useRef(false)
  const player=useRef<{controller:AbortController;audio?:HTMLAudioElement;url?:string}|null>(null)
  const stopHold=()=>{if(hold.current)clearTimeout(hold.current.timer);hold.current=null}
  function stopSpeech(){
    const current=player.current
    player.current=null
    current?.controller.abort();current?.audio?.pause()
    if(current?.url)URL.revokeObjectURL(current.url)
  }
  useEffect(()=>()=>{stopHold();stopSpeech()},[chatOpen,groupKey])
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
    if(!notice)return
    const timer=setTimeout(()=>setNotice(''),2300)
    return ()=>clearTimeout(timer)
  },[notice])
  function toggleSelected(id:string){
    setSelected(old=>old?.includes(id)?old.filter(value=>value!==id):[...(old||[]),id])
  }
  async function removeMessages(ids:string[]){
    if(!ids.length||deleteBusy.current)return
    deleteBusy.current=true
    try{
      if(!await confirmDialog({title:'删除消息',message:ids.length===1?'删除这条群聊消息？':'删除选中的 '+ids.length+' 条群聊消息？',danger:true,confirmLabel:'删除'}))return
      if(activeChat.current&&saveHistory(old=>old.filter(row=>!ids.includes(row.id))))setSelected(null)
    }finally{deleteBusy.current=false}
  }
  async function saveGroupAlbum(owner:string,entry:NonNullable<typeof albumImage>){
    setAlbumImage(null)
    try{
      const response=entry.src.startsWith('/api/attachments/')?await localHandle(entry.src,{method:'GET'}):await fetch(entry.src)
      if(!response.ok||Number(response.headers.get('content-length'))>ALBUM_LIMIT)throw Error('图片不可用或超过相册大小限制')
      const blob=await response.blob()
      await addAlbumPhoto(owner,blob,{note:'来自群聊',date:entry.row.at.slice(0,10)})
      if(activeChat.current)setNotice('已存入私人相册')
    }catch(error){if(activeChat.current)setGroupError(error instanceof Error?error.message:'无法存入相册')}
  }
  async function speakGroup(row:CircleMessage){
    if(!speak||!row.authorId)return
    stopSpeech();const current:NonNullable<typeof player.current>={controller:new AbortController()}
    player.current=current
    try{
      const blob=await speak(row.authorId,cleanupMessageText(row.text),current.controller.signal)
      if(player.current!==current)return
      current.url=URL.createObjectURL(blob);current.audio=new Audio(current.url)
      current.audio.onended=()=>{if(player.current===current)stopSpeech()}
      await current.audio.play()
    }catch(error){
      if(player.current===current){stopSpeech();setGroupError(error instanceof Error?error.message:'语音播放失败')}
    }
  }
  async function regenerateGroup(row:CircleMessage){
    if(!reply||!row.authorId||request.current||sendGesture.current||messages.at(-1)?.id!==row.id)return
    const member=members.find(author=>author.id===row.authorId)
    const recent=messages.slice(0,-1).slice(-18)
    if(!member||!recent.some(entry=>entry.authorId===null))return
    const messageId=id(),controller=new AbortController()
    request.current=controller;setBusy(true);setGroupError('');setTyping({member,messageId})
    try{
      const updated=await reply(member.id,recent,controller.signal,{conversationId:toolConversationId,messageId})
      if(controller.signal.aborted||!activeChat.current)return
      if(!updated.trim())throw Error('模型没有返回可显示的文字')
      saveHistory(old=>old.map(item=>item.id===row.id?{...item,id:messageId,text:updated,at:iso()}:item))
    }catch(error){if(!controller.signal.aborted)setGroupError(member.name+'：'+circleReplyHint(error))}
    finally{if(request.current===controller){request.current=null;setBusy(false);setTyping(null)}}
  }
  const me={id:'',name:'我',avatar:userAvatar}
  const momentsMe={...me,name:userName?.trim()||me.name}
  const identities=new Map(assistants.map(assistant=>[assistant.id,assistant]))
  const visiblePosts=posts.filter(post=>!post.assistantId||identities.has(post.assistantId))
  const momentIds=visiblePosts.filter(post=>post.assistantId).map(post=>post.id)
  const unreadMoment=momentIds.some(postId=>!seen.has(postId))
  useEffect(()=>{
    if(chatOpen||panel!=='moments'||!unreadMoment)return
    const next=new Set([...seen,...momentIds])
    try{localStorage.setItem(SEEN,JSON.stringify([...next]))}catch{/* keep the current view marked read */}
    setSeen(next);notifyPulseSurfaceChanged('')
  },[chatOpen,panel,unreadMoment,posts])
  useEffect(()=>{
    if(!cameraMenu)return
    const away=(event:PointerEvent)=>{
      if(event.target instanceof Element&&!event.target.closest('.qj-moments-camera'))setCameraMenu(false)
    }
    document.addEventListener('pointerdown',away,true)
    return ()=>document.removeEventListener('pointerdown',away,true)
  },[cameraMenu])
  useEffect(()=>()=>request.current?.abort(),[])
  useLayoutEffect(()=>observeComposerSize(field.current),[chatOpen,groupDraft,tray,mentionOpen])
  useEffect(()=>{
    if(!chatOpen){
      request.current?.abort();fileRead.current?.abort();setTray(null);setGroupError('')
      return
    }
    return ()=>{request.current?.abort();fileRead.current?.abort()}
  },[chatOpen,groupKey])
  function dismissTray(restoreFocus=false){
    setTray(null)
    if(restoreFocus&&tray==='modes')trayFocus.current?.focus({preventScroll:true})
  }
  useEffect(()=>{
    if(!chatOpen||!tray)return
    const off=pushBackHandler(()=>{dismissTray(true);return true})
    const dismiss=(e:PointerEvent)=>{
      if(e.target instanceof Element&&!e.target.closest('[data-circle-tray],[data-circle-tray-button]')&&tray!=='voice')dismissTray()
    }
    document.addEventListener('pointerdown',dismiss)
    if(tray==='modes')document.querySelector<HTMLButtonElement>('.qj-circle-mode[aria-checked=true]')?.focus({preventScroll:true})
    return ()=>{off();document.removeEventListener('pointerdown',dismiss)}
  },[chatOpen,tray])
  function toggleTray(next:Tray){setTray(current=>current===next?null:next)}
  function insertDraft(value:string){
    const start=field.current?.selectionStart??groupDraft.length,end=field.current?.selectionEnd??start
    setGroupDraft((groupDraft.slice(0,start)+value+groupDraft.slice(end)).slice(0,4000));setTray(null)
    requestAnimationFrame(()=>{field.current?.focus({preventScroll:true});field.current?.setSelectionRange(start+value.length,start+value.length)})
  }
  async function readMomentImage(file:File,kind:'cover'|'post'){
    const readId=++photoRead.current[kind], setBusy=kind==='cover'?setCoverBusy:setPhotoBusy
    setBusy(true);setError('')
    try{
      const result=await compressPhoto(file)
      if(photoRead.current[kind]!==readId)return
      if(kind==='cover'){
        localStorage.setItem(COVER,result)
        setCover(result)
      }else setPhoto(result)
    }catch{if(photoRead.current[kind]===readId)setError('未能使用这张照片。请检查图片格式、文件大小（不超过 15 MB）或设备存储。')}
    finally{if(photoRead.current[kind]===readId)setBusy(false)}
  }
  function startMoment(mode:'camera'|'album'|'text'){
    setMomentMode(mode);setError('');setPhoto('');setText('');setAudience('');setCameraMenu(false);setPanel('post')
    if(mode==='camera')momentCamera.current?.click()
    if(mode==='album')momentAlbum.current?.click()
  }
  function exitPost(){
    ++photoRead.current.post;setPhotoBusy(false);setError('');setPanel('moments')
  }
  const editPost=(postId:string,change:(row:Post)=>Post)=>savePosts(old=>old.map(row=>row.id===postId?change(row):row))
  function publish(){
    const value=text.trim()
    if((!value&&!photo)||(audience&&!assistants.some(assistant=>assistant.id===audience)))return
    const postId=id()
    if(!savePosts(old=>[{id:postId,at:iso(),text:value,audience:audience||null,...(photo?{photo}:{})},...old]))return
    setText('');setAudience('');setPhoto('');setError('');setPanel('moments')
    onMomentPublished?.(postId)
  }
  async function pickGroupImage(file:File){
    fileRead.current?.abort()
    const controller=new AbortController()
    fileRead.current=controller
    setReadingMedia(true);setGroupError('')
    try{
      const image=await readChatImage(file,controller.signal)
      if(activeChat.current&&!controller.signal.aborted)setGroupMedia(image)
    }catch(error){if(!controller.signal.aborted)setGroupError(error instanceof Error?error.message:'图片读取失败')}
    finally{if(fileRead.current===controller){fileRead.current=null;setReadingMedia(false)}}
  }
  async function sendGroup(note?:{text:string;accepted:()=>void}){
    if(request.current||sendGesture.current||readingMedia||!members.length)return
    const source=field.current,selected=note?null:groupMedia
    sendGesture.current=true
    let text:string, mediaId:string|undefined
    let delivery:ReturnType<typeof circleReplyTargets>
    try{
      const value=note?note.text:ime.readText(groupDraft)
      text=(typeof value==='string'?value:await value).trim()
      if(!activeChat.current||field.current!==source||(!text&&!selected))return
      delivery=circleReplyTargets(members,text,prefs)
      if(delivery.targets.length&&!reply){setGroupError('聊天室未配置可用的对话服务。');return}
      if(selected){
        setSavingMedia(true)
        // Group history is local-only, including when chat uses a remote gateway.
        const {assetId:savedId}=await persistChatMedia(selected,{localOnly:true})
        if(!validChatMediaId(savedId))throw Error('图片未保存，请重试。')
        mediaId=savedId
        if(!activeChat.current||field.current!==source){
          void localHandle(chatMediaPath(savedId),{method:'DELETE'});return
        }
      }
    }catch(error){
      if(activeChat.current)setGroupError(error instanceof Error?error.message:'图片发送失败，请重试。')
      return
    }finally{sendGesture.current=false;if(selected)setSavingMedia(false)}
    const {targets,lastSpeaker}=delivery
    const userMessage:CircleMessage={id:id(),at:iso(),authorId:null,authorName:'用户',text,...(mediaId?(selected?.sticker?{stickerId:mediaId}:{imageId:mediaId}):{})}
    setGroupError('')
    if(!saveHistory(old=>[...old,userMessage])){
      if(mediaId)void localHandle(chatMediaPath(mediaId),{method:'DELETE'})
      return
    }
    if(note)note.accepted()
    else{
      setGroupDraft(current=>current.trim()===text?'':current)
      setGroupMedia(current=>current===selected?null:current)
    }
    setTray(null);setMentionCaret(null);scrolling.jump()
    if(lastSpeaker)savePrefs({...prefs,lastSpeaker})
    if(!targets.length||!reply)return
    const recent=[...messages,userMessage].slice(-18)
    const controller=new AbortController()
    request.current=controller;setBusy(true)
    const failed:string[]=[]
    try{
      const queue=[...targets];const replied=new Set<string>()
      for(let qi=0;qi<queue.length;qi++){const target=queue[qi];replied.add(target.id)
        if(controller.signal.aborted)break
        const messageId=id()
        setTyping({member:target,messageId})
        try{
          const result=await reply(target.id,recent.slice(-18),controller.signal,{conversationId:toolConversationId,messageId})
          if(controller.signal.aborted)break
          if(!result.trim()){failed.push(target.name+'：模型没有返回可显示的文字');continue}
          const row={id:messageId,at:iso(),authorId:target.id,authorName:target.name,text:result}
          if(!saveHistory(old=>[...old,row]))break
          recent.push(row)
          // 助手回复里 @对方 → 对方接话一次，防循环。
          for(const next of circleMentionFollowUps(members,target.id,result,replied))queue.push(next)
        }catch(error){if(!controller.signal.aborted)failed.push(target.name+'：'+circleReplyHint(error))}
      }
    }finally{
      if(request.current===controller){request.current=null;setBusy(false);setTyping(null)}
      if(!controller.signal.aborted&&failed.length)setGroupError(failed.join('；'))
    }
  }
  if(chatOpen)return <section className="qj-circle-chat" aria-label="聊天室">
    {messageEdit&&<MessageEditDialog key={messageEdit.id} initialText={messageEdit.text} onCancel={()=>setMessageEdit(null)}
      onSave={text=>saveHistory(old=>old.map(row=>row.id===messageEdit.id?{...row,text}:row))}/>}
    {posterOpen&&selected&&<ChatPoster messages={messages.filter(row=>selected.includes(row.id)).map(row=>({
      role:row.authorId===null?'user':'assistant',authorName:row.authorId===null?userName||'我':row.authorName,content:row.text,
      stickerSources:row.authorId===null?libraryStickerSources:authorStickerSources.get(row.authorId),
      avatar:assetUrl((row.authorId===null?userAvatar:members.find(member=>member.id===row.authorId)?.avatar)||''),
      attachments:validChatMediaId(row.imageId)?[{name:'图片',src:localAttachmentUrl(chatMediaPath(row.imageId))}]:validChatMediaId(row.stickerId)?[{name:'表情',src:localAttachmentUrl(chatMediaPath(row.stickerId)),sticker:true}]:undefined,
    }))} assistantName="聊天室" userName={userName||'我'} onClose={()=>setPosterOpen(false)}/>}
    {chatPhoto&&<ChatPhotoViewer photo={chatPhoto} onClose={()=>setChatPhoto(null)}/>}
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
    <div className="qj-circle-messages" ref={log} role="log" aria-label="群聊消息" {...scrolling.events}>
      <div className="qj-circle-entries" ref={entries}>
        {!messages.length&&<p className="qj-circle-chat-empty">打个招呼吧。</p>}
        {messages.map((row,i)=>{
          const member=row.authorId===null?me:members.find(member=>member.id===row.authorId)||{id:'',name:row.authorName}
          const tools=showToolCalls&&row.authorId?callsForReply(toolCalls,toolConversationId,row.authorId,row.id,row.id):[]
          const parts=groupStickerParts(row.text,row.authorId===null?libraryStickerSources:authorStickerSources.get(row.authorId))
          const body=parts.map((part,index)=>
            typeof part==='string'?part:<img key={index} className="qj-chat-sticker" src={part.src} alt={part.alt} loading="lazy" referrerPolicy="no-referrer"/>)
          const attachedSticker=validChatMediaId(row.stickerId)
            ?<img className="qj-chat-sticker" src={localAttachmentUrl(chatMediaPath(row.stickerId))} alt="图片表情" loading="lazy" decoding="async"/>:null
          const bare=parts.every(part=>typeof part!=='string'||!part.trim()||emojiOnly.test(part.trim()))
          return <Fragment key={row.id}>
            {(i===0||Date.parse(row.at)-Date.parse(messages[i-1].at)>=5*60000||circleDay(new Date(row.at))!==circleDay(new Date(messages[i-1].at)))&&
              <time className="qj-circle-message-time" dateTime={row.at}>{chatTime(row.at)}</time>}
            <article className={'qj-circle-message'+(row.authorId===null?' is-mine':'')+(selected?' selecting':'')}
              onPointerDown={event=>{
                if(event.button!==0||selected||(event.target as Element).closest('button,input,textarea,summary'))return
                stopHold();suppressPhoto.current=false
                hold.current={x:event.clientX,y:event.clientY,timer:setTimeout(()=>{hold.current=null;suppressPhoto.current=true;setMessageAction(row.id)},500)}
              }}
              onPointerMove={event=>{const start=hold.current;if(start&&Math.hypot(event.clientX-start.x,event.clientY-start.y)>10){suppressPhoto.current=true;stopHold()}}}
              onPointerUp={stopHold} onPointerCancel={stopHold} onPointerLeave={stopHold}
              onContextMenu={event=>{if(!selected){event.preventDefault();stopHold();suppressPhoto.current=true;setMessageAction(row.id)}}}
              onClickCapture={event=>{if(selected&&!(event.target as Element).closest('.qj-circle-select')){event.preventDefault();event.stopPropagation();toggleSelected(row.id)}}}>
              {selected&&<input className="qj-circle-select" type="checkbox" checked={selected.includes(row.id)} aria-label={'选择消息：'+(row.text.slice(0,25)||'图片')}
                onClick={event=>{event.stopPropagation();toggleSelected(row.id)}} readOnly/>}
              <Face member={member}/><div><small>{member.name}</small>
                {tools.length
                  ?<div className="qj-circle-tool-bubble"><MessageToolTrace calls={tools}/>{(row.text||attachedSticker)&&<div className="qj-circle-tool-reply">{body}{attachedSticker}</div>}</div>
                  :(row.text||attachedSticker)&&<p data-circle-bare={bare||undefined}>{body}{attachedSticker}</p>}
                {validChatMediaId(row.imageId)&&<img className="qj-circle-chat-image" data-chat-photo-open="" role="button" aria-haspopup="dialog" tabIndex={0}
                  draggable={false} src={localAttachmentUrl(chatMediaPath(row.imageId))} alt="聊天图片"
                  onClick={event=>{if(suppressPhoto.current&&event.detail!==0){suppressPhoto.current=false;return}event.currentTarget.focus({preventScroll:true});setChatPhoto({alt:'聊天图片',sources:[event.currentTarget.src]})}}
                  onKeyDown={event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();event.currentTarget.click()}}}/>}
                {messageAction===row.id&&!selected&&<MessageActionBar close={()=>setMessageAction('')}
                  album={validChatMediaId(row.imageId)||validChatMediaId(row.stickerId)||parts.some(part=>typeof part!=='string')?()=>{
                    const image=parts.find(part=>typeof part!=='string')
                    const attached=row.imageId||row.stickerId
                    const src=validChatMediaId(attached)?chatMediaPath(attached):typeof image==='object'?image.src:''
                    if(src){setMessageAction('');setAlbumImage({src,row})}
                  }:undefined}
                  edit={row.text.trim()?()=>{setMessageAction('');setMessageEdit(row)}:undefined}
                  copy={row.text.trim()?()=>{setMessageAction('');void writeClipboardText(row.text).then(ok=>setNotice(ok?'已复制':'没能复制，请重试'))}:undefined}
                  select={()=>{setMessageAction('');setSelected([row.id])}}
                  speak={speak&&row.authorId&&row.text.trim()?()=>{setMessageAction('');void speakGroup(row)}:undefined}
                  remove={()=>{setMessageAction('');void removeMessages([row.id])}}
                  regenerate={reply&&row.authorId&&messages.at(-1)?.id===row.id&&messages.some(item=>item.authorId===null)?()=>{setMessageAction('');void regenerateGroup(row)}:undefined}
                  busy={busy}/>}
              </div>
            </article>
          </Fragment>
        })}
        {typing&&!messages.some(row=>row.id===typing.messageId)&&(liveCalls.length
          ?<article className="qj-circle-message"><Face member={typing.member}/>
            <div><small>{typing.member.name}</small><div className="qj-circle-tool-bubble"><MessageToolTrace calls={liveCalls}/></div></div>
          </article>
          :<ChatWaitingIndicator className="qj-circle-typing" label={typing.member.name+'正在回复'}/>)}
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
      {!following&&<button type="button" className="qj-icon qj-circle-latest" aria-label="回到最新" onClick={scrolling.jump}><IconArrowBottom size={15}/></button>}
      {tray==='emoji'&&<div className="qj-circle-compose-tray" data-circle-tray><EmojiPicker onClose={()=>dismissTray()} onEmoji={insertDraft} onSticker={url=>{setGroupMedia({...stickerAttachment(url),sticker:true});setTray(null)}}/></div>}
      <input ref={imagePicker} hidden type="file" aria-label="选择群聊图片" accept="image/*" onChange={event=>{
        const input=event.currentTarget,file=input.files?.[0];input.value=''
        if(file)void pickGroupImage(file)
      }}/>
      {groupMedia&&<div className="qj-attachment-list" aria-label={groupMedia.sticker?'待发送表情':'待发送图片'}>
        <ChatDraftAttachment name={groupMedia.sticker?'图片表情':groupMedia.name} src={groupMedia.dataUrl}
          removeLabel={groupMedia.sticker?'移除待发送表情':'移除待发送图片'} disabled={savingMedia} onRemove={()=>setGroupMedia(null)}/>
      </div>}
      {tray==='voice'&&transcribe?<ComposerVoiceRecorder onClose={()=>dismissTray()} onTranscribe={transcribe}
        onUse={text=>insertDraft((groupDraft?'\n':'')+text)}/>:<div className="qj-composer">
        <PaperFooterPrint slot="circle-chat"/>
        <div className="qj-compose-box">
          <ExpandableTextarea textareaRef={field} className="qj-compose-input" value={groupDraft} rows={3} maxLength={4000}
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
            <ChatNotebookButton destination="聊天室（群聊）" panelHost={()=>notebookHost.current} canSend={!busy&&!savingMedia&&!readingMedia&&!!members.length}
              beforeOpen={()=>{setTray(null);setMentionCaret(null)}} send={(text,accepted)=>sendGroup({text,accepted})}/>
            <button type="button" className="qj-icon" data-circle-tray-button aria-label="表情" aria-expanded={tray==='emoji'} onClick={()=>toggleTray('emoji')}><IconEmoji size={19}/></button>
            {transcribe&&<button type="button" className="qj-icon" data-circle-tray-button aria-label="语音输入（转文字）" onClick={()=>toggleTray('voice')}><IconMic size={19}/></button>}
            <button type="button" className="qj-icon" data-circle-tray-button aria-label="添加图片或动图" disabled={savingMedia||readingMedia} onClick={()=>{setTray(null);imagePicker.current?.click()}}><IconPhoto size={18}/></button>
            <button type="button" className="qj-send" data-circle-tray-button aria-label="发送群聊消息" disabled={busy||savingMedia||readingMedia||(!groupDraft.trim()&&!ime.active&&!groupMedia)||!members.length} onPointerDown={ime.preserveFocus} onClick={()=>void sendGroup()}><IconSend size={17}/></button>
          </div>
        </div>
        <div ref={notebookHost}/>
      </div>}
    </div>
  </section>
  return <section className="qj-page qj-circle">
    <input ref={coverPicker} type="file" accept="image/*" aria-label="选择朋友圈背景图片" hidden onChange={event=>{
      const file=event.currentTarget.files?.[0];event.currentTarget.value=''
      if(file)void readMomentImage(file,'cover')
    }}/>
    <input ref={momentCamera} type="file" accept="image/*" capture="environment" aria-label="拍摄动态照片" hidden onChange={event=>{
      const file=event.currentTarget.files?.[0];event.currentTarget.value=''
      if(file)void readMomentImage(file,'post')
    }}/>
    <input ref={momentAlbum} type="file" accept="image/*" aria-label="从相册挑选动态照片" hidden onChange={event=>{
      const file=event.currentTarget.files?.[0];event.currentTarget.value=''
      if(file)void readMomentImage(file,'post')
    }}/>
    {panel==='moments'&&<MomentsPanel quickAccess={momentsQuickAccess} onBack={()=>cameraMenu?setCameraMenu(false):onBack()} toolbar={
      <div className="qj-moments-camera">
        <button type="button" className="qj-icon" aria-label="发动态" title="发动态" aria-expanded={cameraMenu}
          onClick={()=>setCameraMenu(!cameraMenu)}><IconCamera size={19}/></button>
        {cameraMenu&&<div role="group" aria-label="发布方式" className="qj-moments-camera-menu">
          <button type="button" onClick={()=>startMoment('camera')}><IconCamera size={16}/>拍摄</button>
          <button type="button" onClick={()=>startMoment('album')}><IconPhoto size={16}/>从相册选择</button>
          <button type="button" onClick={()=>startMoment('text')}><IconEdit size={16}/>仅发文字</button>
        </div>}
      </div>}>
    <div className="qj-moments-cover">
      <button type="button" className="qj-moments-cover-hit" aria-label="更换朋友圈背景" onClick={()=>{setCameraMenu(false);coverPicker.current?.click()}} disabled={coverBusy}>
        {cover?<img src={cover} alt=""/>:<span><IconPhoto size={15}/>{coverBusy?'正在更换…':'更换背景'}</span>}
      </button>
      <div className="qj-moments-identity"><strong>{momentsMe.name}</strong><Face member={momentsMe}/></div>
    </div>
    {!visiblePosts.length&&<p className="qj-circle-empty">圈子还很安静，写一条动态吧。</p>}
    {visiblePosts.map(post=><article className="qj-circle-post" key={post.id}>
      <Face member={(post.assistantId&&identities.get(post.assistantId))||momentsMe}/>
      <div className="qj-circle-post-body">
        <header><strong>{post.assistantId?identities.get(post.assistantId)?.name||'助手':momentsMe.name}</strong><small>{post.visibility==='private'?'只给你的悄悄话':post.audience?'指定：'+(identities.get(post.audience)?.name||'已移除的助手'):'圈内可见'}</small></header>
        {post.text&&<p>{post.text}</p>}
        {typeof post.photo==='string'&&imageType.test(post.photo)&&<button type="button" className="qj-circle-photo" aria-label="查看动态照片" onClick={()=>{setOpenPhoto(post.photo||'');setPanel('photo')}}><img src={post.photo} alt="动态照片" loading="lazy"/></button>}
        <footer>
          <time dateTime={post.at}>{dateTime(post.at)}</time>
          <div className="qj-circle-actions">
            <button type="button" className="qj-action" aria-pressed={post.liked===true} onClick={()=>editPost(post.id,row=>({...row,liked:!row.liked}))}><IconHeart size={16}/>{post.liked?'已赞':'点赞'}</button>
            <button type="button" className="qj-action" onClick={()=>{setCommenting(commenting===post.id?'':post.id);setComment('')}}>评论</button>
            <button type="button" className="qj-icon" aria-label="动态操作" aria-expanded={menu===post.id} onClick={()=>setMenu(menu===post.id?'':post.id)}><IconMore size={16}/></button>
          </div>
        </footer>
        {menu===post.id&&<button type="button" className="qj-action qj-circle-delete" onClick={async()=>{
          if(await confirmDialog({title:'删除动态',message:'删除这条本机动态及其评论？',confirmLabel:'删除',danger:true})){savePosts(old=>old.filter(row=>row.id!==post.id));setMenu('')}
        }}><IconTrash size={15}/>删除动态</button>}
        <MomentReactions post={post} identities={identities} userName={momentsMe.name}/>
        {commenting===post.id&&<form className="qj-circle-inline" onSubmit={e=>{
          e.preventDefault()
          if(comment.trim()&&editPost(post.id,row=>({...row,comments:[...(Array.isArray(row.comments)?row.comments:[]),comment.trim()]}))){setComment('');setCommenting('')}
        }}><input aria-label="写评论" value={comment} onChange={e=>setComment(e.target.value)} maxLength={300} placeholder="写评论…"/><button type="submit" className="qj-icon" aria-label="发送评论" disabled={!comment.trim()}><IconSend size={16}/></button></form>}
      </div>
    </article>)}
    {error&&<p role="alert">{error}</p>}
    </MomentsPanel>}
    {panel==='post'&&<PaperPanel title="发动态" onClose={exitPost}>
      <form className="qj-circle-form" onSubmit={event=>{event.preventDefault();publish()}}>
        <ExpandableTextarea fieldLabel="动态内容" rows={4} maxLength={1000} value={text} onChange={event=>setText(event.target.value)} placeholder="写下这一刻…" />
        {momentMode!=='text'&&!photo&&<button type="button" className="qj-action qj-circle-pick-photo" onClick={()=>momentAlbum.current?.click()} disabled={photoBusy}><IconPhoto size={16}/>{photoBusy?'照片读取中…':'添加照片'}</button>}
        {photo&&<div className="qj-circle-actions"><img className="qj-circle-thumb" src={photo} alt="待发布照片"/><button type="button" className="qj-action" onClick={()=>setPhoto('')}>移除照片</button></div>}
        <label>范围标记<select value={audience} onChange={event=>setAudience(event.target.value)}>
          <option value="">圈内可见</option>
          {assistants.map(assistant=><option key={assistant.id} value={assistant.id}>指定：{assistant.name}</option>)}
        </select></label>
        <small><IconLock size={12}/>动态保存在本机。所选范围内的助手可以通过各自配置的模型读取本条动态、决定是否互动，不会附带私聊或记忆。</small>
        {error&&<p role="alert">{error}</p>}
        <button type="submit" className="qj-pill" disabled={photoBusy||(!text.trim()&&!photo)||!!audience&&!assistants.some(assistant=>assistant.id===audience)}>发布到本机圈子</button>
      </form>
    </PaperPanel>}
    {panel==='photo'&&<PaperPanel title="动态照片" onClose={()=>setPanel('moments')}><img className="qj-circle-full-photo" src={openPhoto} alt="动态照片"/></PaperPanel>}
  </section>
}
