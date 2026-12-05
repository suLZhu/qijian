import {useEffect,useRef,useState} from 'react'
import {ExpandableTextarea} from './ExpandableTextarea'
import {IconBack,IconCalendar,IconCircleChat,IconExpand,IconMoments,IconChevronRight,IconGamepad,IconLock,IconMore,IconPlus,IconSend,IconTrash} from './icons'
import {PaperPanel} from './WindowHome'
import {confirmDialog} from './uiDialog'
import {assetUrl} from './apiBase.mjs'
import {circleDay,circleMonth,circleMonthDays} from './circleDates.mjs'
import './CompanionCircle.css'

const POSTS='ai-home.companionCircle.v1'
const TODOS='ai-home.companionCircle.todos.v1'
const CHAT='ai-home.companionCircle.chat.v1'
type Member={id:string;name:string;avatar?:string}
type Post={id:string;at:string;text:string;audience:string|null;liked?:boolean;comments?:string[];photo?:string}
type Todo={id:string;day:string;text:string;done:boolean}
export type CircleMessage={id:string;at:string;authorId:string|null;authorName:string;text:string}
export type CircleReply=(target:string,history:CircleMessage[],signal:AbortSignal)=>Promise<string>
const id=()=>globalThis.crypto?.randomUUID?.()||Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)
const iso=()=>new Date().toISOString()
const dateTime=(at:string)=>new Date(at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})
const imageType=/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/
const isPost=(x:Post)=>typeof x.at==='string'&&typeof x.text==='string'&&(x.audience===null||typeof x.audience==='string')
const isTodo=(x:Todo)=>typeof x.day==='string'&&typeof x.text==='string'&&typeof x.done==='boolean'
const isMessage=(x:CircleMessage)=>typeof x.at==='string'&&typeof x.text==='string'&&typeof x.authorName==='string'&&(x.authorId===null||typeof x.authorId==='string')

function useRows<T extends {id:string}>(key:string,validate:(row:T)=>boolean,onError:(message:string)=>void){
  function read():T[]{
    const entries=JSON.parse(localStorage.getItem(key)||'[]')
    if(!Array.isArray(entries))throw Error('Invalid circle data')
    return entries.filter((item):item is T=>item&&typeof item.id==='string'&&validate(item))
  }
  const [rows,setRows]=useState(()=>{try{return read()}catch{return []}})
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

export function CompanionCircle({assistants,userAvatar,reply}:{assistants:Member[];userAvatar?:string;reply?:CircleReply}){
  const [error,setError]=useState('')
  const [groupError,setGroupError]=useState('')
  const [posts,savePosts]=useRows<Post>(POSTS,isPost,setError)
  const [todos,saveTodos]=useRows<Todo>(TODOS,isTodo,setError)
  const [history,saveHistory]=useRows<CircleMessage>(CHAT+'.'+JSON.stringify(assistants.slice(0,2).map(member=>member.id).sort()),isMessage,setGroupError)
  const [panel,setPanel]=useState<'calendar'|'moments'|'post'|'games'|'chat'|'photo'|null>(null)
  const [text,setText]=useState('')
  const [audience,setAudience]=useState('')
  const [photo,setPhoto]=useState('')
  const [photoBusy,setPhotoBusy]=useState(false)
  const [openPhoto,setOpenPhoto]=useState('')
  const [menu,setMenu]=useState('')
  const [commenting,setCommenting]=useState('')
  const [comment,setComment]=useState('')
  const [groupDraft,setGroupDraft]=useState('')
  const [address,setAddress]=useState('')
  const [typing,setTyping]=useState('')
  const [busy,setBusy]=useState(false)
  const request=useRef<AbortController|null>(null)
  const tail=useRef<HTMLDivElement>(null)
  const stick=useRef(true)
  const members=assistants.slice(0,2)
  const activeIds=new Set(members.map(a=>a.id))
  const messages=history.filter(m=>m.authorId===null||activeIds.has(m.authorId))
  const me={id:'',name:'我',avatar:userAvatar}
  useEffect(()=>()=>request.current?.abort(),[])
  useEffect(()=>{if(panel==='chat'&&stick.current)tail.current?.scrollIntoView({block:'nearest'})},[panel,history,typing])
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
  async function sendGroup(){
    if(request.current||!reply||!groupDraft.trim())return
    const targets=address?members.filter(member=>member.id===address):members
    if(!targets.length)return
    const userMessage:CircleMessage={id:id(),at:iso(),authorId:null,authorName:'用户',text:groupDraft.trim()}
    setGroupError('')
    if(!saveHistory(old=>[...old,userMessage]))return
    const recent=[...messages,userMessage].slice(-18)
    const controller=new AbortController()
    request.current=controller;setBusy(true);setGroupDraft('');stick.current=true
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
      request.current=null;setBusy(false);setTyping('')
      if(!controller.signal.aborted&&failed.length)setGroupError(failed.join('、')+'未能回复，请检查模型配置或网络。')
    }
  }
  return <section className="qj-page qj-circle">
    <div className="qj-circle-launcher" aria-label="圈子应用">
      <MiniCalendar todos={todos} onOpen={()=>setPanel('calendar')}/>
      <div className="qj-circle-apps">
        <button type="button" className="qj-circle-app qj-circle-group" aria-haspopup="dialog" onClick={()=>{stick.current=true;setGroupError('');setPanel('chat')}}>
          <span className="qj-circle-app-tile"><IconCircleChat size={25}/></span><span>三人群聊</span>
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
      <Face member={me}/>
      <div className="qj-circle-post-body">
        <header><strong>我</strong><small>{post.audience?'指定：'+(assistants.find(assistant=>assistant.id===post.audience)?.name||'已移除的助手'):'圈内可见（仅本机）'}</small></header>
        {post.text&&<p>{post.text}</p>}
        {typeof post.photo==='string'&&imageType.test(post.photo)&&<button type="button" className="qj-circle-photo" aria-label="查看动态照片" onClick={()=>{setOpenPhoto(post.photo||'');setPanel('photo')}}><img src={post.photo} alt="动态照片" loading="lazy"/></button>}
        <footer>
          <time dateTime={post.at}>{dateTime(post.at)}</time>
          <div className="qj-circle-actions">
            <button type="button" className="qj-action" aria-pressed={post.liked===true} onClick={()=>editPost(post.id,row=>({...row,liked:!row.liked}))}>{post.liked?'♥ 已赞':'♡ 点赞'}</button>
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
    {panel==='chat'&&<PaperPanel title="三人群聊" onClose={hide}>
      <div className="qj-circle-chat">
        <div className="qj-circle-roster">{[me,...members].map(member=><span key={member.id}><Face member={member}/>{member.name}</span>)}</div>
        <small>本次回复会参考该助手自己的相关记忆；不发送私聊原文、待办或动态。</small>
        <div className="qj-circle-messages" role="log" aria-label="群聊消息" onScroll={e=>{
          const el=e.currentTarget
          stick.current=el.scrollHeight-el.clientHeight-el.scrollTop<42
        }}>
          {!messages.length&&<p className="qj-circle-empty">群里还没有消息，打个招呼吧。</p>}
          {messages.map(row=><div className={'qj-circle-message'+(row.authorId===null?' is-mine':'')} key={row.id}>
            <Face member={row.authorId===null?me:members.find(member=>member.id===row.authorId)||{id:'',name:row.authorName}}/>
            <div><small>{row.authorId===null?'我':members.find(member=>member.id===row.authorId)?.name||row.authorName} · {dateTime(row.at)}</small><p>{row.text}</p></div>
          </div>)}
          <div ref={tail}/>
        </div>
        {typing&&<small role="status">{typing}正在回复…</small>}
        {groupError&&<small role="alert">{groupError}</small>}
        <form className="qj-circle-form" onSubmit={event=>{event.preventDefault();void sendGroup()}}>
          <label>请谁回复<select value={activeIds.has(address)?address:''} disabled={busy} onChange={event=>setAddress(event.target.value)}>
            <option value="">两位依次回复</option>{members.map(member=><option key={member.id} value={member.id}>只请 {member.name} 回复</option>)}
          </select></label>
          <div className="qj-circle-inline">
            <input aria-label="群聊消息" value={groupDraft} maxLength={4000} placeholder="说点什么…" onChange={e=>setGroupDraft(e.target.value)}/>
            <button type="submit" className="qj-icon" aria-label="发送群聊消息" disabled={busy||!groupDraft.trim()||!members.length||!reply}><IconSend size={17}/></button>
          </div>
        </form>
      </div>
    </PaperPanel>}
    {panel==='games'&&<PaperPanel title="小游戏与自主足迹" onClose={hide}>
      <p>这里先留一个位置。已有小游戏仍可在小手机打开。</p>
    </PaperPanel>}
  </section>
}
