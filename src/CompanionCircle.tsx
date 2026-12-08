import {useEffect,useLayoutEffect,useMemo,useRef,useState,Fragment} from 'react'
import {ExpandableTextarea} from './ExpandableTextarea'
import {IconArrowBottom,IconBack,IconCheck,IconClose,IconEmoji,IconMic,IconCalendar,IconCircleChat,IconExpand,IconMoments,IconChevronRight,IconGamepad,IconHeart,IconLock,IconMore,IconPhoto,IconPlus,IconSend,IconTrash} from './icons'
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
import {circleMentions,circleReplyPrefs,circleReplyTargets} from './circleReplyModes.mjs'
import {PaperPanel} from './WindowHome'
import {confirmDialog} from './uiDialog'
import {assetUrl} from './apiBase.mjs'
import {circleDay,circleMonth,circleMonthDays} from './circleDates.mjs'
import {PULSE_POSTS,PULSE_SURFACE_EVENT,readPulseSurface} from './pulseSurfaces.mjs'
import './CompanionCircle.css'

const POSTS=PULSE_POSTS
const TODOS='ai-home.companionCircle.todos.v1'
const CHAT='ai-home.companionCircle.chat.v1'
type Member={id:string;name:string;avatar?:string}
type Post={id:string;at:string;text:string;audience:string|null;assistantId?:string;visibility?:'public'|'private';liked?:boolean;comments?:string[];photo?:string}
type Todo={id:string;day:string;text:string;done:boolean}
export type CircleMessage={id:string;at:string;authorId:string|null;authorName:string;text:string;stickerId?:string;imageId?:string}
export type CircleReply=(target:string,history:CircleMessage[],signal:AbortSignal)=>Promise<string>
const id=()=>globalThis.crypto?.randomUUID?.()||Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)
const iso=()=>new Date().toISOString()
const dateTime=(at:string)=>new Date(at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})
const imageType=/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/
const isPost=(x:Post)=>typeof x.at==='string'&&typeof x.text==='string'&&(x.audience===null||typeof x.audience==='string')
const isTodo=(x:Todo)=>typeof x.day==='string'&&typeof x.text==='string'&&typeof x.done==='boolean'
const validChatMediaId=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9-]{36}$/i.test(value)
const chatMediaPath=(id:string)=>'/api/attachments/'+id
const isMessage=(x:CircleMessage)=>typeof x.at==='string'&&typeof x.text==='string'&&typeof x.authorName==='string'&&(x.authorId===null||typeof x.authorId==='string')

function useRows<T extends {id:string}>(key:string,validate:(row:T)=>boolean,onError:(message:string)=>void){
  function read():T[]{
    const entries=JSON.parse(localStorage.getItem(key)||'[]')
    if(!Array.isArray(entries))throw Error('Invalid circle data')
    return entries.filter((item):item is T=>item&&typeof item.id==='string'&&validate(item))
  }
  const [rows,setRows]=useState(()=>{try{return read()}catch{return []}})
  useEffect(()=>{
    if(key!==POSTS)return
    const refresh=()=>{try{setRows(read())}catch{/* keep last valid rows */}}
    window.addEventListener(PULSE_SURFACE_EVENT,refresh);window.addEventListener('storage',refresh)
    return ()=>{window.removeEventListener(PULSE_SURFACE_EVENT,refresh);window.removeEventListener('storage',refresh)}
  },[key])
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

function MiniCalendar({todos,onOpen}:{todos:Todo[];onOpen:()=>void}){
  const now=new Date()
  const today=circleDay(now)
  const openDays=new Set(todos.filter(row=>!row.done).map(row=>row.day))
  return <button type="button" className="qj-circle-mini-calendar" aria-label="放大小日历" aria-haspopup="dialog" onClick={onOpen}>
    <span className="qj-circle-mini-title"><b>{now.getMonth()+1}月</b><IconExpand size={13}/></span>
    <span className="qj-circle-mini-grid" aria-hidden="true">
      {Array.from('一二三四五六日').map(day=><small key={day}>{day}</small>)}
      {circleMonthDays(circleMonth(now)).map((day,i)=><span key={day||i} data-today={day===today||undefined}
        data-todo={day&&openDays.has(day)||undefined}>{day?Number(day.slice(-2)):''}</span>)}
    </span>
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

const replyModes=[
  {id:'turn',title:'轮流接话',description:'每条消息一位回复'},
  {id:'sequence',title:'两位依次',description:'第二位能接着第一位说'},
  {id:'mention',title:'仅 @点名',description:'没点名就不抢话'},
] as const
type Tray='modes'|'emoji'|'mention'|'voice'
function chatTime(at:string){
  const timestamp=new Date(at)
  return (circleDay(timestamp)===circleDay()?'今天 '+timestamp.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}):dateTime(at))
}

export function CompanionCircle({assistants,userAvatar,reply,chatOpen,onOpenChat,onBack,transcribe,libraryStickerSources,worldbookStickerSources}:{
  assistants:Member[];userAvatar?:string;reply?:CircleReply;chatOpen:boolean;onOpenChat:()=>void;onBack:()=>void
  libraryStickerSources?:ReadonlySet<string>;worldbookStickerSources?:ReadonlyMap<string,ReadonlySet<string>>
  transcribe?:(file:File,signal:AbortSignal)=>Promise<string>
}){
  const [error,setError]=useState('')
  const [groupError,setGroupError]=useState('')
  const [posts,savePosts]=useRows<Post>(POSTS,isPost,setError)
  const [todos,saveTodos]=useRows<Todo>(TODOS,isTodo,setError)
  const members=assistants.slice(0,2)
  const authorStickerSources=useMemo(()=>{
    const scoped=new Map<string,Set<string>>()
    for(const author of assistants.slice(0,2)){
      scoped.set(author.id,new Set([...(libraryStickerSources||[]),...(worldbookStickerSources?.get(author.id)||[])]))
    }
    return scoped
  },[assistants,libraryStickerSources,worldbookStickerSources])
  const invites=members.flatMap(member=>{const game=readPulseSurface(member.id).game;return game?[{member,game}]:[]})
  const groupKey=JSON.stringify(members.map(member=>member.id).sort())
  const [history,saveHistory]=useRows<CircleMessage>(CHAT+'.'+groupKey,isMessage,setGroupError)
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
  const [panel,setPanel]=useState<'calendar'|'moments'|'post'|'games'|'photo'|null>(null)
  const [text,setText]=useState('')
  const [audience,setAudience]=useState('')
  const [photo,setPhoto]=useState('')
  const [photoBusy,setPhotoBusy]=useState(false)
  const [openPhoto,setOpenPhoto]=useState('')
  const [menu,setMenu]=useState('')
  const [commenting,setCommenting]=useState('')
  const [comment,setComment]=useState('')
  const [groupDraft,setGroupDraft]=useState('')
  const [groupMedia,setGroupMedia]=useState<(Omit<Awaited<ReturnType<typeof readChatImage>>,'animated'>&{sticker?:boolean})|null>(null)
  const [savingMedia,setSavingMedia]=useState(false),[readingMedia,setReadingMedia]=useState(false)
  const [tray,setTray]=useState<Tray|null>(null)
  const [following,setFollowing]=useState(true)
  const [typing,setTyping]=useState('')
  const [busy,setBusy]=useState(false)
  const request=useRef<AbortController|null>(null)
  const log=useRef<HTMLDivElement>(null)
  const entries=useRef<HTMLDivElement>(null)
  const field=useRef<HTMLTextAreaElement>(null)
  const imagePicker=useRef<HTMLInputElement>(null)
  const fileRead=useRef<AbortController|null>(null)
  const trayFocus=useRef<HTMLButtonElement>(null)
  const sendGesture=useRef(false)
  const activeChat=useRef(chatOpen);activeChat.current=chatOpen
  const ime=useChatComposerIme(field,setGroupDraft,`${groupKey}:${chatOpen}:${tray==='voice'}`)
  const scrolling=useChatBottomFollow({viewport:log,content:entries,active:chatOpen,scope:groupKey,rows:'.qj-circle-message',onFollowChange:setFollowing})
  const activeIds=new Set(members.map(a=>a.id))
  const messages=history.filter(m=>m.authorId===null||activeIds.has(m.authorId))
  const me={id:'',name:'我',avatar:userAvatar}
  useEffect(()=>()=>request.current?.abort(),[])
  useLayoutEffect(()=>observeComposerSize(field.current),[chatOpen,groupDraft,tray])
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
  function openChat(){
    setGroupError('');onOpenChat()
  }
  function toggleTray(next:Tray){setTray(current=>current===next?null:next)}
  function insertDraft(value:string){
    const start=field.current?.selectionStart??groupDraft.length,end=field.current?.selectionEnd??start
    setGroupDraft((groupDraft.slice(0,start)+value+groupDraft.slice(end)).slice(0,4000));setTray(null)
    requestAnimationFrame(()=>{field.current?.focus({preventScroll:true});field.current?.setSelectionRange(start+value.length,start+value.length)})
  }
  function hide(){
    request.current?.abort();setPanel(null);setError('');setMenu('')
  }
  const editPost=(postId:string,change:(row:Post)=>Post)=>savePosts(old=>old.map(row=>row.id===postId?change(row):row))
  function publish(){
    const value=text.trim()
    if((!value&&!photo)||(audience&&!assistants.some(assistant=>assistant.id===audience)))return
    if(!savePosts(old=>[{id:id(),at:iso(),text:value,audience:audience||null,...(photo?{photo}:{})},...old]))return
    setText('');setAudience('');setPhoto('');setError('');setPanel('moments')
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
  async function sendGroup(){
    if(request.current||sendGesture.current||readingMedia||!members.length)return
    const source=field.current,selected=groupMedia
    sendGesture.current=true
    let text:string, mediaId:string|undefined
    let delivery:ReturnType<typeof circleReplyTargets>
    try{
      const value=ime.readText(groupDraft)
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
    setGroupDraft(current=>current.trim()===text?'':current)
    setGroupMedia(current=>current===selected?null:current);setTray(null);scrolling.jump()
    if(lastSpeaker)savePrefs({...prefs,lastSpeaker})
    if(!targets.length||!reply)return
    const recent=[...messages,userMessage].slice(-18)
    const controller=new AbortController()
    request.current=controller;setBusy(true)
    const failed:string[]=[]
    try{
      for(const target of targets){
        if(controller.signal.aborted)break
        setTyping(target.name)
        try{
          const result=await reply(target.id,recent.slice(-18),controller.signal)
          if(controller.signal.aborted)break
          if(!result.trim()){failed.push(target.name);continue}
          const row={id:id(),at:iso(),authorId:target.id,authorName:target.name,text:result}
          if(!saveHistory(old=>[...old,row]))break
          recent.push(row)
        }catch{if(!controller.signal.aborted)failed.push(target.name)}
      }
    }finally{
      if(request.current===controller){request.current=null;setBusy(false);setTyping('')}
      if(!controller.signal.aborted&&failed.length)setGroupError(failed.join('、')+'未能回复，请检查模型配置或网络。')
    }
  }
  if(chatOpen)return <section className="qj-circle-chat" aria-label="聊天室">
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
    </header>
    <div className="qj-circle-messages" ref={log} role="log" aria-label="群聊消息" {...scrolling.events}>
      <div className="qj-circle-entries" ref={entries}>
        {!messages.length&&<p className="qj-circle-chat-empty">打个招呼吧。</p>}
        {messages.map((row,i)=>{
          const member=row.authorId===null?me:members.find(member=>member.id===row.authorId)||{id:'',name:row.authorName}
          return <Fragment key={row.id}>
            {(i===0||Date.parse(row.at)-Date.parse(messages[i-1].at)>=5*60000||circleDay(new Date(row.at))!==circleDay(new Date(messages[i-1].at)))&&
              <time className="qj-circle-message-time" dateTime={row.at}>{chatTime(row.at)}</time>}
            <article className={'qj-circle-message'+(row.authorId===null?' is-mine':'')}>
              <Face member={member}/><div><small>{member.name}</small>{row.text&&<p>
                {groupStickerParts(row.text,row.authorId===null?libraryStickerSources:authorStickerSources.get(row.authorId)).map((part,index)=>
                  typeof part==='string'?part:<img key={index} className="qj-chat-sticker" src={part.src} alt={part.alt} loading="lazy" referrerPolicy="no-referrer"/>)}
              </p>}
                {validChatMediaId(row.stickerId)&&<img className="qj-chat-sticker" src={localAttachmentUrl(chatMediaPath(row.stickerId))} alt="图片表情"/>}
                {validChatMediaId(row.imageId)&&<img className="qj-circle-chat-image" src={localAttachmentUrl(chatMediaPath(row.imageId))} alt="聊天图片"/>}
              </div>
            </article>
          </Fragment>
        })}
        {typing&&<small className="qj-circle-typing" role="status">{typing}正在回复…</small>}
      </div>
    </div>
    {groupError&&<small className="qj-circle-chat-error" role="alert">{groupError}</small>}
    <div className="qj-circle-compose">
      {!following&&<button type="button" className="qj-icon qj-circle-latest" aria-label="回到最新" onClick={scrolling.jump}><IconArrowBottom size={15}/></button>}
      {tray==='emoji'&&<div className="qj-circle-compose-tray" data-circle-tray><EmojiPicker onClose={()=>dismissTray()} onEmoji={insertDraft} onSticker={url=>{setGroupMedia({...stickerAttachment(url),sticker:true});setTray(null)}}/></div>}
      {tray==='mention'&&<div className="qj-circle-compose-tray qj-circle-mention" data-circle-tray aria-label="选择要点名的助手">
        {circleMentions(members).map(member=><button type="button" key={member.id} className="qj-action"
          onClick={()=>insertDraft((groupDraft&&!/[\s\p{P}]$/u.test(groupDraft.slice(0,field.current?.selectionStart??groupDraft.length))?' ':'')+'@'+member.alias+' ')}>＠{member.alias}</button>)}
      </div>}
      <input ref={imagePicker} hidden type="file" aria-label="选择群聊图片" accept="image/*" onChange={event=>{
        const input=event.currentTarget,file=input.files?.[0];input.value=''
        if(file)void pickGroupImage(file)
      }}/>
      {groupMedia&&<div className="qj-attachment-list" aria-label={groupMedia.sticker?'待发送表情':'待发送图片'}>
        <span><img className="qj-sticker-draft" src={groupMedia.dataUrl} alt={groupMedia.sticker?'图片表情':groupMedia.name}/>
          <button data-icon-action="" type="button" aria-label={groupMedia.sticker?'移除待发送表情':'移除待发送图片'} disabled={savingMedia} onClick={()=>setGroupMedia(null)}><IconClose size={15}/></button></span>
      </div>}
      {tray==='voice'&&transcribe?<ComposerVoiceRecorder onClose={()=>dismissTray()} onTranscribe={transcribe}
        onUse={text=>insertDraft((groupDraft?'\n':'')+text)}/>:<form className="qj-composer" onSubmit={event=>{event.preventDefault();void sendGroup()}}>
        <div className="qj-compose-box">
          <ExpandableTextarea textareaRef={field} className="qj-compose-input" value={groupDraft} rows={3} maxLength={4000}
            placeholder="输入消息…" aria-label="群聊消息" onChange={e=>setGroupDraft(e.target.value)}
            {...ime.fieldEvents} onKeyDown={e=>{if(ime.enterSends(e)){e.preventDefault();void sendGroup()}}}/>
          <div className="qj-compose-actions">
            <div className="qj-compose-spacer"/>
            <button type="button" className="qj-icon" data-circle-tray-button aria-label="表情" aria-expanded={tray==='emoji'} onClick={()=>toggleTray('emoji')}><IconEmoji size={19}/></button>
            {transcribe&&<button type="button" className="qj-icon" data-circle-tray-button aria-label="语音输入（转文字）" onClick={()=>toggleTray('voice')}><IconMic size={19}/></button>}
            <button type="button" className="qj-icon" data-circle-tray-button aria-label="添加图片或动图" disabled={savingMedia||readingMedia} onClick={()=>{setTray(null);imagePicker.current?.click()}}><IconPhoto size={18}/></button>
            <button type="button" className="qj-icon" data-circle-tray-button aria-label="点名助手" aria-expanded={tray==='mention'} disabled={!members.length} onClick={()=>toggleTray('mention')}><IconPlus size={18}/></button>
            <button type="submit" className="qj-send" data-circle-tray-button aria-label="发送群聊消息" disabled={busy||savingMedia||readingMedia||(!groupDraft.trim()&&!ime.active&&!groupMedia)||!members.length} onPointerDown={ime.preserveFocus}><IconSend size={17}/></button>
          </div>
        </div>
      </form>}
    </div>
  </section>
  return <section className="qj-page qj-circle">
    <div className="qj-circle-launcher" aria-label="圈子应用">
      <MiniCalendar todos={todos} onOpen={()=>setPanel('calendar')}/>
      <div className="qj-circle-apps">
        <button type="button" className="qj-circle-app qj-circle-group" onClick={openChat}>
          <span className="qj-circle-app-tile"><IconCircleChat size={25}/></span><span>聊天室</span>
        </button>
        <button type="button" className="qj-circle-app qj-circle-moments" aria-haspopup="dialog" onClick={()=>setPanel('moments')}>
          <span className="qj-circle-app-tile"><IconMoments size={25}/></span><span>朋友圈</span>
        </button>
      </div>
    </div>
    {panel==='calendar'&&<PaperPanel title="小日历" onClose={hide}><CircleCalendar todos={todos} save={saveTodos}/>{error&&<p role="alert">{error}</p>}</PaperPanel>}
    {panel==='moments'&&<PaperPanel title="朋友圈" onClose={hide}>
    <div className="qj-circle-head">
      <div><small><IconLock size={12}/>动态仅保存在这台设备</small></div>
      <button type="button" className="qj-action" onClick={()=>{setError('');setPanel('post')}}><IconPlus size={15}/>发动态</button>
    </div>
    {!posts.length&&<p className="qj-circle-empty">圈子还很安静，写一条动态吧。</p>}
    {posts.map(post=><article className="qj-circle-post" key={post.id}>
      <Face member={assistants.find(a=>a.id===post.assistantId)|| (post.assistantId?{id:post.assistantId,name:'助手'}:me)}/>
      <div className="qj-circle-post-body">
        <header><strong>{post.assistantId?assistants.find(a=>a.id===post.assistantId)?.name||'助手':'我'}</strong><small>{post.visibility==='private'?'只给你的悄悄话':post.audience?'指定：'+(assistants.find(assistant=>assistant.id===post.audience)?.name||'已移除的助手'):'圈内可见（仅本机）'}</small></header>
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
        {Array.isArray(post.comments)&&post.comments.length>0&&<ul className="qj-circle-comments">{post.comments.filter(value=>typeof value==='string').map((value,i)=><li key={i}><strong>我：</strong>{value}</li>)}</ul>}
        {commenting===post.id&&<form className="qj-circle-inline" onSubmit={e=>{
          e.preventDefault()
          if(comment.trim()&&editPost(post.id,row=>({...row,comments:[...(Array.isArray(row.comments)?row.comments:[]),comment.trim()]}))){setComment('');setCommenting('')}
        }}><input aria-label="写评论" value={comment} onChange={e=>setComment(e.target.value)} maxLength={300} placeholder="写评论…"/><button type="submit" className="qj-icon" aria-label="发送评论" disabled={!comment.trim()}><IconSend size={16}/></button></form>}
      </div>
    </article>)}
    {error&&<p role="alert">{error}</p>}
    </PaperPanel>}
    <button type="button" className="qj-action qj-circle-game" onClick={()=>setPanel('games')}><IconGamepad size={17}/>小游戏与自主足迹</button>
    {panel==='post'&&<PaperPanel title="发动态" onClose={()=>{setError('');setPanel('moments')}}>
      <form className="qj-circle-form" onSubmit={event=>{event.preventDefault();publish()}}>
        <ExpandableTextarea fieldLabel="动态内容" rows={4} maxLength={1000} value={text} onChange={event=>setText(event.target.value)} placeholder="写下这一刻…" />
        <label>照片（可选）<input type="file" accept="image/*" disabled={photoBusy} onChange={async e=>{
          const file=e.target.files?.[0]
          e.target.value=''
          if(!file)return
          setError('');setPhotoBusy(true)
          try{setPhoto(await compressPhoto(file))}catch{setError('无法添加照片，请选择 15 MB 以内的常见图片格式。')}
          finally{setPhotoBusy(false)}
        }}/></label>
        {photo&&<div className="qj-circle-actions"><img className="qj-circle-thumb" src={photo} alt="待发布照片"/><button type="button" className="qj-action" onClick={()=>setPhoto('')}>移除照片</button></div>}
        <label>范围标记<select value={audience} onChange={event=>setAudience(event.target.value)}>
          <option value="">圈内可见</option>
          {assistants.map(assistant=><option key={assistant.id} value={assistant.id}>指定：{assistant.name}</option>)}
        </select></label>
        <small>范围只作本机标记，不会共享聊天或记忆。</small>
        {error&&<p role="alert">{error}</p>}
        <button type="submit" className="qj-pill" disabled={photoBusy||(!text.trim()&&!photo)||!!audience&&!assistants.some(assistant=>assistant.id===audience)}>发布到本机圈子</button>
      </form>
    </PaperPanel>}
    {panel==='photo'&&<PaperPanel title="动态照片" onClose={()=>setPanel('moments')}><img className="qj-circle-full-photo" src={openPhoto} alt="动态照片"/></PaperPanel>}
    {panel==='games'&&<PaperPanel title="小游戏与自主足迹" onClose={hide}>
      {invites.length?invites.map(({member,game})=><article className="qj-circle-post" key={member.id}><Face member={member}/><div><strong>{member.name}</strong><p>{game.text}</p><time dateTime={game.at}>{dateTime(game.at)}</time></div></article>):<p>还没有新的游戏邀约。已有小游戏仍可在小手机打开。</p>}
    </PaperPanel>}
  </section>
}
