import {useCallback,useEffect,useRef,useState,type CSSProperties,type ReactNode} from 'react'
import {IconArchive,IconHeart,IconMail,IconPin,IconPlus,IconSearch,IconStar,IconTrash} from './icons'
import {idbStateWarmed,readHeavyLocal,warmupIdbState,writeHeavyLocal} from './idbStateStore.mjs'
import {useFailureNotice} from './useFailureNotice'
import {confirmDialog} from './uiDialog'
import {ExpandableTextarea} from './ExpandableTextarea'
import {PaperPanel} from './WindowHome'
import {SoftSelect} from './SoftSelect'
import {DateSelect} from './DateSelect'
import {TimeSelect} from './TimeSelect'
import {circleDay} from './circleDates.mjs'
import {readPublicCalendar,updatePublicCalendar,PUBLIC_CALENDAR_EVENT,type PublicTodo} from './publicCalendar.mjs'
import {
  HOME_LIFE_KEY,HOME_LIFE_UPDATED,USER_ACTOR,NOTE_PAPERS,
  LETTER_KIND_LABELS,PAPER_STYLES,ENVELOPE_STYLES,STAMP_STYLES,WAX_STYLES,
  ITEM_KIND_LABELS,archivedNotes,inkOf,normalizeHomeLifeState,
  postDotCount,runHomeSettlement,runHomeTool,searchHomeLife,settleHomeLife,visibleItems,visibleLetters,visibleNotes,
  type FridgeNote,type HomeItem,type HomeLetter,
} from './homeLife.mjs'
import './HomeLife.css'

type Assistant={id:string;name:string}

// 冰箱贴/邮局/收藏柜共用状态：重键落盘，损坏只读不覆盖，未预热只读
// 等预热（同糖果柜口径）。界面操作、助手工具与到期结算走同一条
// 串行写路径（runHomeTool/runHomeSettlement，审计高风险5）：队列里
// 读最新再变更落盘，绝不拿渲染快照整份覆盖并发写入。actor 固定
// user：顾惟的抽屉/物品只看自己的，助手草稿与私人物品界面也
// 看不到（功能本身的隔离，不靠自觉）。
const homeLoad=()=>{
  if(!idbStateWarmed())throw Error('冰箱贴/邮局/收藏柜数据正在加载，请稍后重试')
  return readHeavyLocal(HOME_LIFE_KEY)
}
const homeSave=async(text:string)=>{
  const status=await writeHeavyLocal(HOME_LIFE_KEY,text)
  if(status==='skipped-unwarmed'||status==='superseded')
    throw Error('数据未落盘（'+status+'），本次改动未保存，请重试')
  window.dispatchEvent(new CustomEvent(HOME_LIFE_UPDATED))
  return status
}
function useHomeLife(assistants:Assistant[],userName:string,source:string){
  const [loaded,setLoaded]=useState(()=>normalizeHomeLifeState(readHeavyLocal(HOME_LIFE_KEY)))
  const [warmed,setWarmed]=useState(()=>idbStateWarmed())
  const [loadError,setLoadError]=useState('')
  const [error,setError]=useFailureNotice(source)
  const reload=useCallback(()=>{
    const next=normalizeHomeLifeState(readHeavyLocal(HOME_LIFE_KEY))
    if(next.broken){
      const raw=readHeavyLocal(HOME_LIFE_KEY)
      const backupKey=HOME_LIFE_KEY+'.corrupt-backup'
      if(raw&&!readHeavyLocal(backupKey))void writeHeavyLocal(backupKey,raw).catch(()=>{})
      setLoaded(next)
      return
    }
    // 显示副本先结算（到期信当场可见），落盘走串行队列读最新再
    // 结算——显示副本绝不整份写回，防覆盖并发的助手/UI 写入。
    const displayDue=settleHomeLife(next.state)
    setLoaded(next)
    if(displayDue&&idbStateWarmed()){
      void runHomeSettlement({load:homeLoad,save:homeSave})
        .catch(e=>setError('到期信件结算未落盘：'+String((e as Error)?.message||e)))
    }
  },[setError])
  const retry=useCallback(()=>{
    setLoadError('')
    void warmupIdbState().then(status=>{
      const ready=idbStateWarmed()
      setWarmed(ready)
      setLoadError(ready?'':(status?.error||'数据预热失败，暂时读不到'))
      reload()
    }).catch(e=>{
      const ready=idbStateWarmed()
      setWarmed(ready)
      if(!ready)setLoadError('数据加载失败：'+(e instanceof Error?e.message:String(e)))
      reload()
    })
  },[reload])
  useEffect(()=>{
    window.addEventListener(HOME_LIFE_UPDATED,reload)
    if(idbStateWarmed()){setWarmed(true);setLoadError('');reload()}
    else{retry();reload()}
    return()=>window.removeEventListener(HOME_LIFE_UPDATED,reload)
  },[reload,retry])
  // 只挂最近一封到期信的单次时钟；已有轮换/恢复/工具写入事件都会
  // 刷新 loaded 并重排。进入前台也立即复核，后台暂停不伪称系统闹钟。
  const nextDelivery=loaded.broken?Infinity:loaded.state.letters.reduce((next,letter)=>{
    if(letter.status!=='sealed'||!letter.deliverAt||letter.trashedAt)return next
    return Math.min(next,Date.parse(letter.deliverAt))
  },Infinity)
  useEffect(()=>{
    if(!warmed)return
    const resume=()=>{if(!document.hidden)reload()}
    document.addEventListener('visibilitychange',resume)
    // JS 定时器最大约 24 天；远期信只在达到该上限时重新核实一遍。
    const timeout=Number.isFinite(nextDelivery)
      ?window.setTimeout(reload,Math.min(2147483647,Math.max(0,nextDelivery-Date.now())+30))
      :undefined
    return()=>{document.removeEventListener('visibilitychange',resume);if(timeout!==undefined)window.clearTimeout(timeout)}
  },[nextDelivery,loaded,warmed,reload])
  const act=useCallback(async(name:string,args:Record<string,unknown>)=>{
    if(loaded.broken){setError('数据损坏：原文已保留，暂停改动以免覆盖');return null}
    if(!idbStateWarmed()){setError('数据正在加载，稍后再试');return null}
    try{
      // 与助手工具同一串行路径：队列里读最新，actor 固定 user。
      const result=await runHomeTool(name,args,
        {actorId:USER_ACTOR,assistants,userName,load:homeLoad,save:homeSave})
      setError('')
      reload()
      return result
    }catch(e){
      setError(String((e as Error)?.message||e))
      reload()
      return null
    }
  },[loaded.broken,assistants,userName,reload,setError])
  return {state:loaded.state,broken:loaded.broken,warmed,loadError,retry,error,setError,act}
}

const dayLabel=(iso:string|null)=>iso?iso.slice(0,10):''
const dateTimeLabel=(iso:string|null)=>{
  if(!iso)return ''
  const date=new Date(iso)
  if(Number.isNaN(date.getTime()))return iso.slice(0,16).replace('T',' ')
  const pad=(n:number)=>String(n).padStart(2,'0')
  return date.getFullYear()+'-'+pad(date.getMonth()+1)+'-'+pad(date.getDate())+
    ' '+pad(date.getHours())+':'+pad(date.getMinutes())
}

// 紧凑便签只把真实正文放在主要阅读位置，媒体保留在详情。
const noteBody=(note:FridgeNote)=>/^📌\uFE0F?$/.test(note.text.trim())?'':note.text.trim()?note.text:''
function NotePaper({note,preview=false,detail=false}:{note:FridgeNote;preview?:boolean;detail?:boolean}){
  const style={
    background:note.paperColor,color:note.inkColor||undefined,
    transform:'rotate('+note.rotation+'deg)',
  } as CSSProperties
  const body=noteBody(note)
  const hasImage=(note.kind==='image'||note.kind==='drawing')&&!!note.image
  const sticker=note.kind==='sticker'?note.sticker:note.text.trim()&&!body?note.text.trim():''
  // 紧凑纸片的高度独立于正文；长文缩字但不牺牲可读性。
  // 换行也计入占用，避免短句分行把便签撑高。
  const textUnits=body.length+body.split('\n').length*5+(note.appends.length?16:0)
  const compactSize=textUnits<=14?16:textUnits<=32?14:textUnits<=60?12:10
  if(!detail)Object.assign(style,{'--note-compact-font':compactSize+'px'})
  return <span className={'qj-note-paper'+(preview?' is-preview':'')+(detail?' is-detail':'')} style={style}>
    {note.pinned&&<span className="qj-note-pin" aria-hidden="true"/>}
    {body?<span className="qj-note-text">{body}</span>
      :<span className="qj-note-text is-empty">{hasImage?'图片便签 · 未填写文字':'未填写文字'}</span>}
    {sticker&&<span className="qj-note-sticker" aria-label={'贴纸 '+sticker}>{sticker}</span>}
    {detail&&hasImage&&<img className="qj-note-image" src={note.image} alt={body||'便签图片'}/>}
    {!detail&&!!note.appends.length&&<span className="qj-note-appends">
      {note.appends.slice(-1).map(row=>
        <span key={row.id} style={row.inkColor?{color:row.inkColor}:undefined}>
          {row.authorName}：{row.text}
        </span>)}
    </span>}
    <small className="qj-note-author">{note.authorName}</small>
  </span>
}

// 搜索/已揭下/回收站同口径：正文优先，贴纸和图片仅为内容类型。
function NoteSummary({note}:{note:FridgeNote}){
  const media=note.kind==='sticker'?note.sticker:note.kind==='image'?'（图片便签）'
    :note.kind==='drawing'?'（手绘便签）':note.text.trim()&&!noteBody(note)?note.text:''
  return <i>{[noteBody(note)||'未填写文字',media].filter(Boolean).join(' ')}</i>
}

// ── 公共页上部：冰箱贴大窗口 + 一周日历带（2026-12-30 合版定稿）──
// 窗口里只放贴上去的便签纸，无大标题，右下角小标签「冰箱贴」；
// 便签少时窗口矮、多了铺开。点窗口进整面墙。
export function PublicHomeTop({assistants,userName,publicApps,onOpenFridge}:{
  assistants:Assistant[];userName:string;publicApps?:ReactNode;onOpenFridge:(noteId?:string)=>void
}){
  const home=useHomeLife(assistants,userName,'冰箱贴')
  const notes=home.broken?[]:visibleNotes(home.state,USER_ACTOR)
    .filter(note=>!note.appearAt||Date.parse(note.appearAt)<=Date.now())
  const shown=[...notes].sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt))).slice(0,6)
  const height=shown.length===0?118:shown.length<=3?152:224
  return <div className="qj-public-home">
    <div className="qj-fridge-window" aria-label="冰箱贴"
      style={{blockSize:height}} onClick={()=>onOpenFridge()}>
      {shown.map((note,index)=><button type="button" key={note.id} className="qj-fridge-window-note"
        aria-label={note.authorName+'的便签，展开'} onClick={event=>{event.stopPropagation();onOpenFridge(note.id)}}
        style={{
          insetInlineStart:(3+(index%3)*32.5)+'%',
          insetBlockStart:(shown.length>3?(index<3?5:44):(index%2?14:7))+'%',
          inlineSize:'31%',
          zIndex:index+1,
        } as CSSProperties}>
        <NotePaper note={note} preview/>
      </button>)}
      {!shown.length&&<span className="qj-fridge-window-empty">
        {home.broken?'冰箱贴数据损坏，点开查看':home.warmed?'墙还空着，点进来贴第一张':'正在加载…'}
      </span>}
      <button type="button" onClick={event=>{event.stopPropagation();onOpenFridge()}} className="qj-fridge-window-tag">冰箱贴</button>
    </div>
    <WeekBand/>
    <div className="mini-public-apps">{publicApps}</div>
  </div>
}

// 一周日历带：左星期一到日+日期、今天框选；右当前月份大数字+小字
// 「月」，数字下方今日待办（真数据，接 publicCalendar 同一份）。
// 点带子打开小日历面板增删待办。跨月月份随今天走。
function WeekBand(){
  const [todos,setTodos]=useState<PublicTodo[]>(()=>{try{return readPublicCalendar()}catch{return []}})
  const [error,setError]=useFailureNotice('公共日历')
  const [panel,setPanel]=useState(false)
  const refresh=useCallback(()=>{
    try{setTodos(readPublicCalendar());setError('')}
    catch(e){setError(String((e as Error)?.message||e))}
  },[setError])
  useEffect(()=>{
    refresh()
    window.addEventListener(PUBLIC_CALENDAR_EVENT,refresh)
    return()=>window.removeEventListener(PUBLIC_CALENDAR_EVENT,refresh)
  },[refresh])
  const now=new Date()
  const today=circleDay(now)
  const monday=new Date(now.getFullYear(),now.getMonth(),now.getDate()-((now.getDay()+6)%7),12)
  const days=Array.from({length:7},(_,i)=>{
    const date=new Date(monday.getFullYear(),monday.getMonth(),monday.getDate()+i,12)
    return {key:circleDay(date),label:'一二三四五六日'[i],day:date.getDate()}
  })
  const todayTodos=todos.filter(row=>row.day===today&&!row.done)
  return <>
    <button type="button" className="qj-week-band" aria-label="一周日历，点开小日历"
      aria-haspopup="dialog" onClick={()=>{refresh();setPanel(true)}}>
      <span className="qj-week-days">
        {days.map(row=><span key={row.key} className="qj-week-day"
          data-today={row.key===today||undefined}>
          <small>{row.label}</small><b>{row.day}</b>
        </span>)}
      </span>
      <span className="qj-week-month">
        <span className="qj-week-month-num">{now.getMonth()+1}<small>月</small></span>
        <span className="qj-week-todo">{error?'今日待办·读不到'
          :'今日待办·'+(todayTodos.length
            ?todayTodos[0].text+(todayTodos.length>1?' 等 '+todayTodos.length+' 项':'')
            :'暂无')}</span>
      </span>
    </button>
    {panel&&<PaperPanel title="小日历" onClose={()=>setPanel(false)}>
      <WeekCalendarPanel todos={todos} error={error} refresh={refresh} setError={setError}/>
    </PaperPanel>}
  </>
}

function WeekCalendarPanel({todos,error,refresh,setError}:{
  todos:PublicTodo[];error:string;refresh:()=>void;setError:(text:string)=>void
}){
  const today=circleDay()
  const [selected,setSelected]=useState(today)
  const [draft,setDraft]=useState('')
  const save=(change:(old:PublicTodo[])=>PublicTodo[])=>{
    try{updatePublicCalendar(change);refresh();return true}
    catch(e){setError('待办未保存：'+String((e as Error)?.message||e));return false}
  }
  if(error)return <div>
    <p role="alert">小日历读不到（不是没有待办）：{error}。原文保留，没有被覆盖。</p>
    <button type="button" className="qj-action" onClick={refresh}>重试读取</button>
  </div>
  const dayTodos=todos.filter(row=>row.day===selected)
  return <div className="qj-week-panel">
    <label>日期<DateSelect label="" value={selected} onChange={value=>value&&setSelected(value)}/></label>
    {dayTodos.map(row=><div className="qj-week-panel-row" key={row.id}>
      <label><input type="checkbox" checked={row.done}
        onChange={()=>save(old=>old.map(item=>item.id===row.id?{...item,done:!item.done}:item))}/>
        <span>{row.text}</span></label>
      <button type="button" className="qj-icon" aria-label={'删除待办：'+row.text}
        onClick={()=>save(old=>old.filter(item=>item.id!==row.id))}><IconTrash size={15}/></button>
    </div>)}
    {!dayTodos.length&&<p className="qj-home-empty">这一天没有待办。</p>}
    <form className="qj-home-inline" onSubmit={event=>{
      event.preventDefault()
      const text=draft.trim()
      if(text&&save(old=>[...old,{id:globalThis.crypto.randomUUID(),day:selected,text,done:false}]))setDraft('')
    }}>
      <input aria-label="添加待办" placeholder="记一件待办…" value={draft} maxLength={120}
        onChange={e=>setDraft(e.target.value)}/>
      <button type="submit" className="qj-action" disabled={!draft.trim()}>添加</button>
    </form>
  </div>
}

function HomeShell({title,home,children,actions}:{
  title:string;home:ReturnType<typeof useHomeLife>;children:ReactNode;actions?:ReactNode
}){
  return <section className="qj-home" aria-label={title}>
    <header className="qj-home-head"><strong>{title}</strong><span>{actions}</span></header>
    {home.broken&&<p role="alert" className="qj-home-alert">
      数据损坏：原文已保留在备份键，暂停改动，不会用空的覆盖。</p>}
    {!home.warmed&&<p role="status" className="qj-home-note">
      {home.loadError?('数据加载失败，暂时只读：'+home.loadError):'正在加载…'}
      {home.loadError&&<button type="button" className="qj-action" onClick={home.retry}>重试</button>}
    </p>}
    {home.error&&<p role="alert" className="qj-home-alert">{home.error}</p>}
    {children}
  </section>
}

// ── 冰箱贴整面墙 ────────────────────────────────────────────────────
export function FridgeWall({assistants,userName,initialNoteId=''}:{assistants:Assistant[];userName:string;initialNoteId?:string}){
  const home=useHomeLife(assistants,userName,'冰箱贴')
  const [view,setView]=useState<'wall'|'drawer'>('wall')
  const [query,setQuery]=useState('')
  const [selectedId,setSelectedId]=useState(initialNoteId)
  const [composing,setComposing]=useState(false)
  const wallRef=useRef<HTMLDivElement>(null)
  const dragRef=useRef<{id:string;dx:number;dy:number;moved:boolean}|null>(null)
  const [dragPos,setDragPos]=useState<{id:string;x:number;y:number}|null>(null)
  const now=new Date()
  const wall=visibleNotes(home.state,USER_ACTOR,now)
  const drawer=archivedNotes(home.state,USER_ACTOR,now)
  const trash=home.state.notes.filter(note=>note.trashedAt&&
    (!note.appearAt||Date.parse(note.appearAt)<=now.getTime()||note.authorId===USER_ACTOR))
  const found=query.trim()?searchHomeLife(home.state,USER_ACTOR,query,now).notes:null
  const selected=home.state.notes.find(note=>note.id===selectedId&&!note.trashedAt)
  const myInk=inkOf(home.state,USER_ACTOR,assistants)

  const onPointerDown=(note:FridgeNote)=>(event:React.PointerEvent)=>{
    if(view!=='wall')return
    const wallEl=wallRef.current
    if(!wallEl)return
    const rect=wallEl.getBoundingClientRect()
    dragRef.current={id:note.id,
      dx:event.clientX-rect.left-note.x/100*rect.width,
      dy:event.clientY-rect.top-note.y/100*rect.height,moved:false}
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  }
  const onPointerMove=(event:React.PointerEvent)=>{
    const drag=dragRef.current,wallEl=wallRef.current
    if(!drag||!wallEl)return
    const rect=wallEl.getBoundingClientRect()
    const dragNote=wall.find(row=>row.id===drag.id)
    const maxX=Math.max(0,100-(dragNote?.width||150)/rect.width*100)
    const x=Math.min(maxX,Math.max(0,(event.clientX-rect.left-drag.dx)/rect.width*100))
    const y=Math.min(88,Math.max(0,(event.clientY-rect.top-drag.dy)/rect.height*100))
    if(Math.abs(x-(wall.find(row=>row.id===drag.id)?.x||0))>0.6||
       Math.abs(y-(wall.find(row=>row.id===drag.id)?.y||0))>0.6)drag.moved=true
    if(drag.moved)setDragPos({id:drag.id,x,y})
  }
  const onPointerUp=(note:FridgeNote)=>()=>{
    const drag=dragRef.current
    dragRef.current=null
    if(drag?.moved&&dragPos?.id===note.id){
      void home.act('fridge_notes',{operation:'move',id:note.id,x:dragPos.x,y:dragPos.y})
    }else setSelectedId(note.id)
    setDragPos(null)
  }

  return <HomeShell title="冰箱贴" home={home} actions={<>
    <button type="button" aria-pressed={view==='wall'} onClick={()=>setView('wall')}>墙面</button>
    <button type="button" aria-pressed={view==='drawer'} onClick={()=>setView('drawer')}>
      <IconArchive size={14}/>已揭下{drawer.length?'（'+drawer.length+'）':''}</button>
    <button type="button" onClick={()=>setComposing(true)}><IconPlus size={14}/>贴便签</button>
  </>}>
    <div className="qj-home-search">
      <IconSearch size={15}/>
      <input aria-label="搜便签" placeholder="搜便签（墙上和抽屉里）…" value={query}
        onChange={e=>setQuery(e.target.value)}/>
    </div>
    {found
      ?<div className="qj-home-list">
        {found.map(note=><button type="button" key={note.id} className="qj-home-row"
          onClick={()=>setSelectedId(note.id)}>
          <span><b>{note.authorName}</b><small>{note.archivedAt?'已揭下':'墙上'} · {dayLabel(note.createdAt)}</small></span>
          <NoteSummary note={note}/>
        </button>)}
        {!found.length&&<p className="qj-home-empty">没有找到这样的便签。</p>}
      </div>
      :view==='wall'
        ?<div ref={wallRef} className="qj-fridge-wall" aria-label="冰箱贴墙面">
          {wall.map(note=>{
            const pos=dragPos?.id===note.id?dragPos:note
            const pending=!!note.appearAt&&Date.parse(note.appearAt)>now.getTime()
            return <div key={note.id} role="button" tabIndex={0}
              aria-label={note.authorName+'的便签'+(pending?'（定时，'+dayLabel(note.appearAt)+'出现）':'')}
              className={'qj-fridge-note'+(pending?' is-pending':'')}
              style={{insetInlineStart:pos.x+'%',insetBlockStart:pos.y+'%',
                inlineSize:note.width,zIndex:note.z} as CSSProperties}
              onPointerDown={onPointerDown(note)} onPointerMove={onPointerMove}
              onPointerUp={onPointerUp(note)}
              onKeyDown={event=>{if(event.key==='Enter')setSelectedId(note.id)}}>
              <NotePaper note={note}/>
              {pending&&<small className="qj-note-pending-tag">{dayLabel(note.appearAt)} 出现</small>}
            </div>
          })}
          {!wall.length&&home.warmed&&!home.broken&&<p className="qj-home-empty qj-fridge-empty">
            墙还空着。点「贴便签」贴第一张——他们两个也能随时贴，不用等你确认。</p>}
        </div>
        :<div className="qj-home-list">
          {drawer.map(note=><div key={note.id} className="qj-home-row is-static qj-fridge-drawer-row">
            <span><b>{note.authorName}</b>
              <small>{note.removedByName?note.removedByName+' 揭下 · ':''}{dateTimeLabel(note.archivedAt)}</small></span>
            <NoteSummary note={note}/>
            <span className="qj-home-row-actions">
              <button type="button" className="qj-action" onClick={()=>
                void home.act('fridge_notes',{operation:'repost',id:note.id})}>贴回墙</button>
              <button type="button" className="qj-action" onClick={async()=>{
                if(await confirmDialog({title:'永久删除这张便签？',
                  message:'先去回收站，还能恢复；彻底删在回收站里再确认一次。',
                  confirmLabel:'去回收站',danger:true}))
                  void home.act('fridge_notes',{operation:'trash',id:note.id,confirm:true})
              }}>删除</button>
            </span>
          </div>)}
          {!drawer.length&&<p className="qj-home-empty">抽屉是空的。揭下来的便签放这里，不销毁。</p>}
          {!!trash.length&&<><h4 className="qj-home-subhead">回收站</h4>
            {trash.map(note=><div key={note.id} className="qj-home-row is-static qj-fridge-drawer-row">
              <span><b>{note.authorName}</b><small>{dateTimeLabel(note.trashedAt)}</small></span>
              <NoteSummary note={note}/>
              <span className="qj-home-row-actions">
                <button type="button" className="qj-action" onClick={()=>
                  void home.act('fridge_notes',{operation:'restore',id:note.id})}>恢复</button>
                <button type="button" className="qj-action" onClick={async()=>{
                  if(await confirmDialog({title:'彻底删掉这张便签？',message:'删了就找不回来了。',
                    confirmLabel:'彻底删除',danger:true}))
                    void home.act('fridge_notes',{operation:'purge',id:note.id,confirm:true})
                }}>彻底删除</button>
              </span>
            </div>)}</>}
        </div>}
    <p className="qj-home-note">你的笔迹色
      <span className="qj-ink-dot" style={{background:myInk}} aria-hidden="true"/>
      {['#8a5a3b','#2e7d6b','#8e4a7a','#3a5a8a','#b3543f','#555555'].map(ink=>
        <button key={ink} type="button" className="qj-ink-pick" aria-label={'笔迹色 '+ink}
          aria-pressed={myInk===ink} style={{background:ink}}
          onClick={()=>void home.act('fridge_notes',{operation:'set_ink',inkColor:ink})}/>)}
      他们两个各有自己的笔迹色，贴便签不用你确认。</p>
    {composing&&<NoteComposer assistants={assistants} home={home} onClose={()=>setComposing(false)}/>}
    {selected&&<NoteDetail note={selected} home={home} onClose={()=>setSelectedId('')}/>}
  </HomeShell>
}

function NoteComposer({assistants,home,onClose}:{
  assistants:Assistant[];home:ReturnType<typeof useHomeLife>;onClose:()=>void
}){
  const [kind,setKind]=useState('text')
  const [text,setText]=useState('')
  const [sticker,setSticker]=useState('🌙')
  const [image,setImage]=useState('')
  const [paper,setPaper]=useState(NOTE_PAPERS[0])
  const [width,setWidth]=useState(150)
  const [rotation,setRotation]=useState(-3)
  const [pinned,setPinned]=useState(false)
  const [appearDay,setAppearDay]=useState('')
  const canvasRef=useRef<HTMLCanvasElement>(null)
  const drawingRef=useRef(false)
  const pickImage=(file:File|undefined)=>{
    if(!file)return
    const reader=new FileReader()
    reader.onload=()=>setImage(String(reader.result||''))
    reader.onerror=()=>home.setError('图片读取失败')
    reader.readAsDataURL(file)
  }
  const drawPoint=(event:React.PointerEvent)=>{
    const canvas=canvasRef.current
    if(!canvas)return
    const rect=canvas.getBoundingClientRect()
    const ctx=canvas.getContext('2d')
    if(!ctx)return
    ctx.fillStyle=inkOf(home.state,USER_ACTOR,assistants)
    ctx.beginPath()
    ctx.arc((event.clientX-rect.left)/rect.width*canvas.width,
      (event.clientY-rect.top)/rect.height*canvas.height,3,0,Math.PI*2)
    ctx.fill()
  }
  const submit=async()=>{
    const args:Record<string,unknown>={operation:'post',kind,paperColor:paper,width,rotation,pinned}
    args.text=text
    if(kind==='sticker')args.sticker=sticker
    if(kind==='image')args.image=image
    if(kind==='drawing'){
      const canvas=canvasRef.current
      if(!canvas){home.setError('手绘板没准备好');return}
      args.image=canvas.toDataURL('image/png')
    }
    if(appearDay)args.appearAt=new Date(appearDay+'T08:00:00').toISOString()
    if(await home.act('fridge_notes',args))onClose()
  }
  return <PaperPanel title="贴便签" onClose={onClose}>
    <div className="qj-home-form">
      <div className="qj-home-kind-row" role="group" aria-label="便签形式">
        {[['text','文字'],['image','图片'],['drawing','手绘'],['sticker','贴纸']].map(([value,label])=>
          <button key={value} type="button" aria-pressed={kind===value}
            onClick={()=>setKind(value)}>{label}</button>)}
      </div>
      {kind==='text'&&<ExpandableTextarea aria-label="便签文字" placeholder="写点什么…" value={text}
        onChange={e=>setText(e.target.value)} rows={4}/>}
      {kind==='sticker'&&<>
        <div className="qj-home-kind-row" role="group" aria-label="选贴纸">
          {['🌙','⭐','🌸','🐟','🍬','📌','💌','🌿'].map(row=>
            <button key={row} type="button" aria-pressed={sticker===row}
              onClick={()=>setSticker(row)}>{row}</button>)}
        </div>
        <input aria-label="贴纸旁的话" placeholder="旁边写一句（可选）" value={text}
          onChange={e=>setText(e.target.value)}/>
      </>}
      {kind==='image'&&<>
        <label className="qj-home-file">选一张图片
          <input type="file" accept="image/*" aria-label="选图片便签"
            onChange={e=>pickImage(e.target.files?.[0])}/></label>
        {image&&<img className="qj-home-preview" src={image} alt="便签图片预览"/>}
      </>}
      {kind==='drawing'&&<canvas ref={canvasRef} className="qj-draw-pad" width={480} height={360}
        aria-label="手绘板"
        onPointerDown={event=>{drawingRef.current=true;drawPoint(event)}}
        onPointerMove={event=>{if(drawingRef.current)drawPoint(event)}}
        onPointerUp={()=>{drawingRef.current=false}}/>}
      {(kind==='image'||kind==='drawing')&&<input aria-label="便签图片旁的话" placeholder="旁边写一句（可选）" value={text} onChange={e=>setText(e.target.value)}/>}
      <div className="qj-home-kind-row" role="group" aria-label="纸色">
        {NOTE_PAPERS.map(row=><button key={row} type="button" className="qj-paper-pick"
          aria-label={'纸色 '+row} aria-pressed={paper===row} style={{background:row}}
          onClick={()=>setPaper(row)}/>)}
      </div>
      <label>纸宽 {width}<input type="range" min={70} max={320} value={width}
        aria-label="纸宽" onChange={e=>setWidth(Number(e.target.value))}/></label>
      <label>旋转 {rotation}°<input type="range" min={-45} max={45} value={rotation}
        aria-label="旋转角度" onChange={e=>setRotation(Number(e.target.value))}/></label>
      <label className="qj-home-check"><input type="checkbox" checked={pinned}
        onChange={e=>setPinned(e.target.checked)}/>固定在墙上（揭下要多确认一次）</label>
      <label>定时出现（可选）<DateSelect label="" value={appearDay} onChange={setAppearDay}/></label>
      <button type="button" className="qj-action qj-home-submit" onClick={()=>void submit()}>贴上墙</button>
    </div>
  </PaperPanel>
}

function NoteDetail({note,home,onClose}:{
  note:FridgeNote;home:ReturnType<typeof useHomeLife>;onClose:()=>void
}){
  const [appendText,setAppendText]=useState('')
  const [editText,setEditText]=useState(note.text)
  const mine=note.authorId===USER_ACTOR
  return <PaperPanel title={note.authorName+'的便签'} onClose={onClose}>
    <div className="qj-home-form">
      <div className="qj-note-detail-paper"><NotePaper note={note} detail/></div>
      <small className="qj-home-note">{dateTimeLabel(note.createdAt)}
        {note.pinned?' · 已固定':''}
        {note.appearAt&&Date.parse(note.appearAt)>Date.now()
          ?' · '+dayLabel(note.appearAt)+' 出现':''}</small>
      {note.appends.map(row=><p key={row.id} className="qj-home-append"
        style={row.inkColor?{color:row.inkColor}:undefined}>
        {row.authorName}：{row.text}<small> {dateTimeLabel(row.at)}</small></p>)}
      <form className="qj-home-inline" onSubmit={async event=>{
        event.preventDefault()
        if(appendText.trim()&&await home.act('fridge_notes',
          {operation:'append',id:note.id,text:appendText.trim()}))setAppendText('')
      }}>
        <input aria-label="在这张便签上追加" placeholder="在这张便签上追加一句…"
          value={appendText} onChange={e=>setAppendText(e.target.value)}/>
        <button type="submit" className="qj-action" disabled={!appendText.trim()}>追加</button>
      </form>
      {mine&&<form className="qj-home-inline" onSubmit={async event=>{
        event.preventDefault()
        await home.act('fridge_notes',{operation:'update',id:note.id,text:editText})
      }}>
        <input aria-label="改便签文字" placeholder="补写便签文字…" value={editText} onChange={e=>setEditText(e.target.value)}/>
        <button type="submit" className="qj-action">改好</button>
      </form>}
      <div className="qj-home-kind-row">
        {mine&&<button type="button" onClick={()=>
          void home.act('fridge_notes',{operation:'update',id:note.id,pinned:!note.pinned})}>
          <IconPin size={14}/>{note.pinned?'取消固定':'固定'}</button>}
        <label>旋转 {note.rotation}°<input type="range" min={-45} max={45} value={note.rotation}
          aria-label="旋转角度"
          onChange={e=>void home.act('fridge_notes',
            {operation:'move',id:note.id,rotation:Number(e.target.value)})}/></label>
        <label>纸宽 {note.width}<input type="range" min={70} max={320} value={note.width}
          aria-label="纸宽"
          onChange={e=>void home.act('fridge_notes',
            {operation:'move',id:note.id,width:Number(e.target.value)})}/></label>
      </div>
      {!note.archivedAt&&<button type="button" className="qj-action" onClick={async()=>{
        if(note.pinned&&!await confirmDialog({title:'揭下这张固定便签？',
          message:'固定便签揭下要确认一下，防手滑。揭下进已揭下抽屉，不销毁。',
          confirmLabel:'揭下'}))return
        if(await home.act('fridge_notes',
          {operation:'remove',id:note.id,confirmPinned:note.pinned}))onClose()
      }}>揭下来{mine?'':'（留痕）'}</button>}
    </div>
  </PaperPanel>
}

// ── 栖间邮局 ────────────────────────────────────────────────────────
const PAPER_BG:Record<string,string>={
  '素纸':'#fdfaf2','横线':'repeating-linear-gradient(0deg,#fdfaf2 0 26px,#d8e2ea 26px 27px)',
  '方格':'repeating-linear-gradient(0deg,#fdfaf2 0 22px,#e3ddd0 22px 23px),repeating-linear-gradient(90deg,#fdfaf2 0 22px,#e3ddd0 22px 23px)',
  '花边':'#fdf3f5','星空':'#2c3550','海浪':'#e3eef2','牛皮纸':'#e8d5b5','洒金':'#fbf3da',
}
const ENVELOPE_BG:Record<string,string>={
  '米白':'#f7f1e3','牛皮':'#d9b98a','浅蓝':'#cfdff0','浅粉':'#f6dde0',
  '浅绿':'#dcead9','深蓝':'#3a4a6b','条纹航空':'repeating-linear-gradient(45deg,#f7f1e3 0 14px,#d98a8a 14px 18px,#f7f1e3 18px 32px,#7a9cc4 32px 36px)',
}
const WAX_BG:Record<string,string>={
  '红蜡':'#a83a3a','金蜡':'#c9a24b','蓝蜡':'#3a5a8a','绿蜡':'#3f7d5a','粉蜡':'#d48aa6',
}
const STAMP_MARK:Record<string,string>={
  '三角梅':'🌺','铃兰':'🌿','月亮':'🌙','小鱼':'🐟','邮筒':'📮','星星':'⭐','山茶':'🌸','风筝':'🪁',
}

function LetterCard({letter,onOpen}:{letter:HomeLetter;onOpen:()=>void}){
  const sealed=letter.status==='sealed'
  return <button type="button" className="qj-letter-card" onClick={onOpen}
    style={{background:ENVELOPE_BG[letter.style.envelope]||ENVELOPE_BG['米白']}}>
    <span className="qj-letter-stamp" aria-hidden="true">{STAMP_MARK[letter.style.stamp]||'✉️'}
      <small>{letter.style.stamp}</small></span>
    {letter.style.wax!=='无火漆'&&<span className="qj-letter-wax" aria-hidden="true"
      style={{background:WAX_BG[letter.style.wax]}}/>}
    <span className="qj-letter-meta">
      <b>{letter.title||LETTER_KIND_LABELS[letter.kind]}</b>
      <small>{letter.fromName} → {letter.toName} · {LETTER_KIND_LABELS[letter.kind]}</small>
      <small>{letter.status==='draft'
        ?'未寄出'+(letter.deliverAt?' · 拟 '+dateTimeLabel(letter.deliverAt)+' 送达':'（只有你看得见）')
        :sealed?'已封存，'+dateTimeLabel(letter.deliverAt)+' 送达（打不开）'
        :'已送达 '+dateTimeLabel(letter.deliveredAt)+(letter.readAt?'':' · 未读')}</small>
    </span>
  </button>
}

export function PostOffice({assistants,userName}:{assistants:Assistant[];userName:string}){
  const home=useHomeLife(assistants,userName,'栖间邮局')
  const [tab,setTab]=useState<'inbox'|'drawer'|'sent'|'album'>('inbox')
  const [query,setQuery]=useState('')
  const [selectedId,setSelectedId]=useState('')
  const [composing,setComposing]=useState(false)
  const letters=visibleLetters(home.state,USER_ACTOR)
  const inbox=letters.filter(row=>row.toId===USER_ACTOR&&row.status==='delivered')
  const drawer=letters.filter(row=>row.status==='draft')
  const sent=letters.filter(row=>row.fromId===USER_ACTOR&&row.status!=='draft')
  const found=query.trim()?searchHomeLife(home.state,USER_ACTOR,query).letters:null
  const selected=letters.find(row=>row.id===selectedId)
  const album=(()=>{const map=new Map<string,{stamp:string;count:number;from:string[]}>()
    for(const row of inbox){
      const entry=map.get(row.style.stamp)||{stamp:row.style.stamp,count:0,from:[]}
      entry.count++
      if(!entry.from.includes(row.fromName))entry.from.push(row.fromName)
      map.set(row.style.stamp,entry)
    }return [...map.values()]})()
  const rows=found||(tab==='inbox'?inbox:tab==='drawer'?drawer:sent)
  return <HomeShell title="栖间邮局" home={home} actions={<>
    <button type="button" aria-pressed={tab==='inbox'} onClick={()=>setTab('inbox')}>
      收到的{postDotCount(home.state,USER_ACTOR)?' ●':''}</button>
    <button type="button" aria-pressed={tab==='drawer'} onClick={()=>setTab('drawer')}>未寄出抽屉</button>
    <button type="button" aria-pressed={tab==='sent'} onClick={()=>setTab('sent')}>寄出的</button>
    <button type="button" aria-pressed={tab==='album'} onClick={()=>setTab('album')}>纪念邮册</button>
    <button type="button" onClick={()=>setComposing(true)}><IconPlus size={14}/>写信</button>
  </>}>
    <div className="qj-home-search"><IconSearch size={15}/>
      <input aria-label="搜信" placeholder="搜自己的信…" value={query}
        onChange={e=>setQuery(e.target.value)}/></div>
    {tab==='album'&&!found
      ?<div className="qj-stamp-album">
        {album.map(row=><span key={row.stamp} className="qj-stamp-cell">
          <span aria-hidden="true">{STAMP_MARK[row.stamp]||'✉️'}</span>
          <b>{row.stamp}</b><small>{row.count} 枚 · {row.from.join('、')}寄来</small>
        </span>)}
        {!album.length&&<p className="qj-home-empty">邮册还是空的，收到信后邮票会自动进册。</p>}
      </div>
      :<div className="qj-letter-list">
        {rows.map(row=><LetterCard key={row.id} letter={row} onOpen={()=>setSelectedId(row.id)}/>)}
        {!rows.length&&home.warmed&&<p className="qj-home-empty">
          {found?'没有找到这样的信。'
            :tab==='inbox'?'还没收到信。到日子这里会亮小圆点，不弹窗不催。'
            :tab==='drawer'?'抽屉是空的。写好的信先放这里，只有你看得见。'
            :'还没寄出过信。'}</p>}
      </div>}
    <p className="qj-home-note">未寄出抽屉每人自己的，他们的草稿你看不到，你的他们也看不到。
      封存后送达前谁都打不开，内容是封存当时写定的。</p>
    {composing&&<LetterComposer assistants={assistants} home={home}
      onClose={()=>setComposing(false)}/>}
    {selected&&<LetterDetail letter={selected} home={home} onClose={()=>setSelectedId('')}/>}
  </HomeShell>
}

// 只用 deliverAt：设备本地日期/时分转换成绝对时刻。在草稿与封存之间
// 不重置时钟；旧稿已有时刻即显示其本地时间，未改动则完整沿用原 ISO。
function futureDelivery(day:string,time:string,original?:string|null){
  if(!day||!time)throw Error('请先定送达日期和时间')
  const value=day+' '+time
  const date=new Date(day+'T'+time+':00')
  if(!Number.isFinite(date.getTime())||dateTimeLabel(date.toISOString())!==value)
    throw Error('送达日期或时间无效')
  const iso=original&&dateTimeLabel(original)===value?original:date.toISOString()
  if(Date.parse(iso)<=Date.now())throw Error('送达时间要在将来')
  return iso
}
function LetterSchedule({day,time,onDay,onTime}:{day:string;time:string;onDay:(v:string)=>void;onTime:(v:string)=>void}){
  return <div className="qj-letter-schedule">
    <DateSelect label="送达日期" value={day} onChange={onDay}/>
    <div className="qj-letter-clock"><span>送达时间</span>
      <TimeSelect label="送达时间" value={time} onChange={onTime}/></div>
    <small className="qj-home-note">{day?day+' '+time+' · 设备本地时间':'先选择送达日期 · 设备本地时间'}</small>
  </div>
}
function LetterComposer({assistants,home,onClose}:{
  assistants:Assistant[];home:ReturnType<typeof useHomeLife>;onClose:()=>void
}){
  const [kind,setKind]=useState('letter')
  const [to,setTo]=useState(assistants[0]?.id||'')
  const [title,setTitle]=useState('')
  const [body,setBody]=useState('')
  const [style,setStyle]=useState({paper:'素纸',envelope:'米白',stamp:'三角梅',wax:'无火漆'})
  const [itemName,setItemName]=useState('')
  const [itemNote,setItemNote]=useState('')
  const [deliverDay,setDeliverDay]=useState('')
  const [deliverTime,setDeliverTime]=useState('08:00')
  const [scheduleError,setScheduleError]=useState('')
  const pick=(label:string,value:string,options:readonly string[],set:(v:string)=>void)=>
    <label>{label}<SoftSelect ariaLabel={label} value={value}
      options={options.map(row=>({value:row,label:row}))} onChange={set}/></label>
  return <PaperPanel title="写信" onClose={onClose}>
    <div className="qj-home-form qj-letter-composer">
      <div className="qj-letter-kind-row" role="group" aria-label="信的种类">
        {Object.entries(LETTER_KIND_LABELS).map(([value,label])=>
          <button key={value} type="button" aria-pressed={kind===value}
            onClick={()=>setKind(value)}>{label}</button>)}
      </div>
      <label>寄给<SoftSelect ariaLabel="寄给" value={to}
        options={assistants.map(row=>({value:row.id,label:row.name}))}
        onChange={setTo}/></label>
      {kind==='future'&&<LetterSchedule day={deliverDay} time={deliverTime}
        onDay={v=>{setDeliverDay(v);setScheduleError('')}} onTime={v=>{setDeliverTime(v);setScheduleError('')}}/>}
      {scheduleError&&kind==='future'&&<p role="alert" className="qj-home-alert">{scheduleError}</p>}
      <input aria-label="信的标题" placeholder="标题（可选）" value={title}
        onChange={e=>setTitle(e.target.value)}/>
      <ExpandableTextarea aria-label="信的正文" placeholder={kind==='future'
        ?'现在就写定，封存后到日子才打开…':'写点什么…'} value={body} rows={7}
        onChange={e=>setBody(e.target.value)}
        style={{background:PAPER_BG[style.paper],
          color:style.paper==='星空'?'#eef1f8':undefined}}/>
      {kind==='parcel'&&<>
        <input aria-label="包裹里物品的名字" placeholder="包裹里放什么（物品名）"
          value={itemName} onChange={e=>setItemName(e.target.value)}/>
        <input aria-label="包裹里物品的附言" placeholder="附言（可选）"
          value={itemNote} onChange={e=>setItemNote(e.target.value)}/>
      </>}
      <div className="qj-home-style-grid">
        {pick('信纸',style.paper,PAPER_STYLES,v=>setStyle({...style,paper:v}))}
        {pick('信封',style.envelope,ENVELOPE_STYLES,v=>setStyle({...style,envelope:v}))}
        {pick('邮票',style.stamp,STAMP_STYLES,v=>setStyle({...style,stamp:v}))}
        {pick('火漆',style.wax,WAX_STYLES,v=>setStyle({...style,wax:v}))}
      </div>
      <button type="button" className="qj-action qj-home-submit" onClick={async()=>{
        let deliverAt:string|undefined
        if(kind==='future'){
          try{deliverAt=futureDelivery(deliverDay,deliverTime)}
          catch(e){setScheduleError(String((e as Error).message));return}
        }
        const result=await home.act('post_office',{operation:'compose',kind,to,title,body,style,
          ...(deliverAt?{deliverAt}:{}),
          ...(kind==='parcel'&&itemName.trim()?{itemName:itemName.trim(),itemNote}:{})})
        if(result)onClose()
      }}>放进未寄出抽屉</button>
      <small className="qj-home-note">先放抽屉，在抽屉里封存寄出。未来信按约定的日期和时间送达。</small>
    </div>
  </PaperPanel>
}

function LetterDetail({letter,home,onClose}:{
  letter:HomeLetter;home:ReturnType<typeof useHomeLife>;onClose:()=>void
}){
  const [deliverDay,setDeliverDay]=useState(()=>dateTimeLabel(letter.deliverAt).slice(0,10))
  const [deliverTime,setDeliverTime]=useState(()=>dateTimeLabel(letter.deliverAt).slice(11,16)||'08:00')
  const [scheduleError,setScheduleError]=useState('')
  const mine=letter.fromId===USER_ACTOR
  return <PaperPanel title={letter.title||LETTER_KIND_LABELS[letter.kind]} onClose={onClose}>
    <div className="qj-home-form">
      <small className="qj-home-note">{letter.fromName} → {letter.toName} ·
        {LETTER_KIND_LABELS[letter.kind]} · 写于 {dateTimeLabel(letter.writtenAt)} ·
        信纸{letter.style.paper}/信封{letter.style.envelope}/邮票{letter.style.stamp}
        {letter.style.wax!=='无火漆'?'/'+letter.style.wax:''}</small>
      {letter.status==='sealed'
        ?<p className="qj-home-empty">已封存，{dateTimeLabel(letter.deliverAt)} 送达。
          送达前谁都打不开，作者也一样。</p>
        :<div className="qj-letter-body" style={{background:PAPER_BG[letter.style.paper],
            color:letter.style.paper==='星空'?'#eef1f8':undefined}}>
          {letter.image&&<img className="qj-home-preview" src={letter.image} alt="明信片图"/>}
          <p>{letter.body||'（没有正文）'}</p>
        </div>}
      {letter.status==='draft'&&mine&&<>
        {letter.kind==='future'&&<LetterSchedule day={deliverDay} time={deliverTime}
          onDay={v=>{setDeliverDay(v);setScheduleError('')}} onTime={v=>{setDeliverTime(v);setScheduleError('')}}/>}
        {scheduleError&&<p role="alert" className="qj-home-alert">{scheduleError}</p>}
        <button type="button" className="qj-action qj-home-submit" onClick={async()=>{
          const args:Record<string,unknown>={operation:'seal',id:letter.id}
          if(letter.kind==='future'){
            try{args.deliverAt=futureDelivery(deliverDay,deliverTime,letter.deliverAt)}
            catch(e){setScheduleError(String((e as Error).message));return}
          }
          if(await home.act('post_office',args))onClose()
        }}>封存寄出</button>
        <button type="button" className="qj-action" onClick={async()=>{
          if(await confirmDialog({title:'丢弃这封草稿？',message:'丢了就找不回来了。',
            confirmLabel:'丢弃',danger:true})&&
            await home.act('post_office',{operation:'discard',id:letter.id}))onClose()
        }}>丢弃草稿</button>
      </>}
      {letter.status==='delivered'&&letter.toId===USER_ACTOR&&<div className="qj-home-kind-row">
        {!letter.readAt&&<button type="button" onClick={()=>
          void home.act('post_office',{operation:'mark_read',id:letter.id})}>标已读</button>}
        <button type="button" onClick={async()=>{
          if(await home.act('post_office',{operation:'collect',id:letter.id}))
            home.setError('')
        }}>收进收藏柜</button>
      </div>}
    </div>
  </PaperPanel>
}

// ── 收藏柜（统一数字物品）──────────────────────────────────────────
export function CollectionCabinet({assistants,userName}:{
  assistants:Assistant[];userName:string
}){
  const home=useHomeLife(assistants,userName,'收藏柜')
  const [query,setQuery]=useState('')
  const [selectedId,setSelectedId]=useState('')
  const [composing,setComposing]=useState(false)
  const items=visibleItems(home.state,USER_ACTOR)
  const found=query.trim()?searchHomeLife(home.state,USER_ACTOR,query).items:null
  const shown=found||items
  const displayed=shown.filter(row=>row.displayed&&row.holderId===USER_ACTOR)
  const rest=shown.filter(row=>!displayed.includes(row))
  const selected=items.find(row=>row.id===selectedId)
  const trash=home.state.items.filter(row=>row.trashedAt&&row.holderId===USER_ACTOR)
  const card=(item:HomeItem)=><button type="button" key={item.id} className="qj-item-card"
    onClick={()=>setSelectedId(item.id)}>
    {item.image?<img src={item.image} alt=""/>:<span className="qj-item-mark" aria-hidden="true">
      {item.kind==='postcard'?'💌':item.kind==='gift'?'🎁':item.kind==='game'?'🎲':'✦'}</span>}
    <b>{item.name}</b>
    <small>{ITEM_KIND_LABELS[item.kind]} · {item.creatorName}做的
      {item.holderId!==USER_ACTOR?' · '+item.holderName+'分享给你看':''}
      {item.favorite?' · 已收藏':''}</small>
  </button>
  return <HomeShell title="收藏柜" home={home} actions={<>
    <button type="button" onClick={()=>setComposing(true)}><IconPlus size={14}/>做一件</button>
  </>}>
    <div className="qj-home-search"><IconSearch size={15}/>
      <input aria-label="搜物品" placeholder="搜物品…" value={query}
        onChange={e=>setQuery(e.target.value)}/></div>
    {!!displayed.length&&<><h4 className="qj-home-subhead">展示架</h4>
      <div className="qj-item-grid is-display">{displayed.map(card)}</div></>}
    <div className="qj-item-grid">{rest.map(card)}</div>
    {!shown.length&&home.warmed&&<p className="qj-home-empty">
      {found?'没有找到这样的物品。':'柜子还是空的。做第一件，或等明信片、包裹送到收进来。'}</p>}
    {!!trash.length&&<><h4 className="qj-home-subhead">回收站</h4>
      {trash.map(item=><div key={item.id} className="qj-home-row is-static">
        <span><b>{item.name}</b><small>{dateTimeLabel(item.trashedAt)}</small></span>
        <span className="qj-home-row-actions">
          <button type="button" className="qj-action" onClick={()=>
            void home.act('collection_cabinet',{operation:'restore',id:item.id})}>恢复</button>
          <button type="button" className="qj-action" onClick={async()=>{
            if(await confirmDialog({title:'彻底删掉这件物品？',message:'删了就找不回来了。',
              confirmLabel:'彻底删除',danger:true}))
              void home.act('collection_cabinet',{operation:'purge',id:item.id,confirm:true})
          }}>彻底删除</button>
        </span>
      </div>)}</>}
    <p className="qj-home-note">这里只看你持有的和分享给你的；他们两个的私人物品各自隔离，
      分享单件才可见。</p>
    {composing&&<ItemComposer assistants={assistants} home={home}
      onClose={()=>setComposing(false)}/>}
    {selected&&<ItemDetail item={selected} assistants={assistants} home={home}
      onClose={()=>setSelectedId('')}/>}
  </HomeShell>
}

function ItemComposer({assistants,home,onClose}:{
  assistants:Assistant[];home:ReturnType<typeof useHomeLife>;onClose:()=>void
}){
  const [name,setName]=useState('')
  const [kind,setKind]=useState('gift')
  const [description,setDescription]=useState('')
  const [note,setNote]=useState('')
  const [giveTo,setGiveTo]=useState('')
  return <PaperPanel title="做一件物品" onClose={onClose}>
    <div className="qj-home-form">
      <input aria-label="物品名字" placeholder="名字" value={name}
        onChange={e=>setName(e.target.value)}/>
      <label>种类<SoftSelect ariaLabel="种类" value={kind}
        options={Object.entries(ITEM_KIND_LABELS).map(([value,label])=>({value,label}))}
        onChange={setKind}/></label>
      <ExpandableTextarea aria-label="物品说明" placeholder="说明（可选）" value={description} rows={3}
        onChange={e=>setDescription(e.target.value)}/>
      <input aria-label="附言" placeholder="附言（可选）" value={note}
        onChange={e=>setNote(e.target.value)}/>
      <label>做好送给<SoftSelect ariaLabel="做好送给" value={giveTo}
        options={[{value:'',label:'自己持有'},
          ...assistants.map(row=>({value:row.id,label:row.name}))]}
        onChange={setGiveTo}/></label>
      <button type="button" className="qj-action qj-home-submit" onClick={async()=>{
        if(await home.act('collection_cabinet',{operation:'create',name,kind,description,note,
          ...(giveTo?{giveTo}:{})}))onClose()
      }}>做好</button>
    </div>
  </PaperPanel>
}

function ItemDetail({item,assistants,home,onClose}:{
  item:HomeItem;assistants:Assistant[];home:ReturnType<typeof useHomeLife>;onClose:()=>void
}){
  const [giftTo,setGiftTo]=useState(assistants[0]?.id||'')
  const mine=item.holderId===USER_ACTOR
  return <PaperPanel title={item.name} onClose={onClose}>
    <div className="qj-home-form">
      {item.image&&<img className="qj-home-preview" src={item.image} alt=""/>}
      <small className="qj-home-note">{ITEM_KIND_LABELS[item.kind]} ·
        {item.creatorName}做的 · {dayLabel(item.createdAt)} ·
        现在{item.holderName}持有{item.favorite?' · 已收藏':''}
        {item.displayed?' · 展示中':''}</small>
      {item.description&&<p>{item.description}</p>}
      {item.note&&<p className="qj-home-append">附言：{item.note}</p>}
      <h4 className="qj-home-subhead">来历</h4>
      {item.provenance.map((row,index)=><p key={index} className="qj-home-append">
        {dayLabel(row.at)} {row.event}：{row.fromName} → {row.toName}
        {row.note?'（'+row.note+'）':''}</p>)}
      {mine?<>
        <div className="qj-home-kind-row">
          <button type="button" aria-pressed={item.favorite} onClick={()=>
            void home.act('collection_cabinet',{operation:'favorite',id:item.id})}>
            <IconHeart size={14}/>{item.favorite?'取消收藏':'收藏'}</button>
          <button type="button" aria-pressed={item.displayed} onClick={()=>
            void home.act('collection_cabinet',{operation:'display',id:item.id})}>
            <IconStar size={14}/>{item.displayed?'撤下展示':'摆上展示架'}</button>
          <button type="button" onClick={async()=>{
            if(await confirmDialog({title:'把这件放进回收站？',message:'还能恢复。',
              confirmLabel:'进回收站'})&&
              await home.act('collection_cabinet',{operation:'trash',id:item.id}))onClose()
          }}><IconTrash size={14}/>进回收站</button>
        </div>
        <div className="qj-home-inline">
          <SoftSelect ariaLabel="送给谁" value={giftTo}
            options={assistants.map(row=>({value:row.id,label:row.name}))}
            onChange={setGiftTo}/>
          <button type="button" className="qj-action" onClick={async()=>{
            if(await home.act('collection_cabinet',
              {operation:'gift',id:item.id,to:giftTo}))onClose()
          }}><IconMail size={14}/>送出去</button>
          <button type="button" className="qj-action" onClick={()=>
            void home.act('collection_cabinet',
              {operation:item.sharedTo.includes(giftTo)?'unshare':'share',id:item.id,to:giftTo})}>
            {item.sharedTo.includes(giftTo)?'取消分享':'分享给他看'}</button>
        </div>
      </>:<p className="qj-home-note">这是{item.holderName}分享给你看的（只读）。</p>}
    </div>
  </PaperPanel>
}
