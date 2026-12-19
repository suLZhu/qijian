import {useRef,useState} from 'react'
import type {DreamNote} from './dreamStore.mjs'
import './DreamJournal.css'

const dreamDate=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'long',day:'numeric'})
const dreamWeekday=new Intl.DateTimeFormat('zh-CN',{weekday:'long'})

const coverDrawings=['wildflower','airplane','cottage','sprig','cats','record']
const pageDrawings=[
  ['cottage','airplane','sprig'],
  ['wildflower','record','cats'],
  ['sprig','wildflower','airplane'],
  ['cats','cottage','record'],
]
function DreamDrawings({cover,index}:{cover?:boolean;index:number}){
  return <div className="dream-illustrations" aria-hidden="true">
    {(cover?coverDrawings:pageDrawings[(index-1)%pageDrawings.length]).map(drawing=>
      <span key={drawing} data-dream-doodle={drawing}/>)}
  </div>
}

// 梦正文只渲染 **加粗**，其余原文保留（pre-wrap 排版不变）；落单的 ** 直接剥掉。
function DreamText({text}:{text:string}){
  return <>{text.split(/(\*\*[^*]+\*\*)/g).map((part,index)=>
    part.startsWith('**')&&part.endsWith('**')&&part.length>4
      ? <strong key={index}>{part.slice(2,-2)}</strong>
      : part.replaceAll('**',''))}</>
}

function RadioMoon(){return <svg className="radio-log-meter" viewBox="0 0 40 31" fill="none" aria-hidden="true"><path d="M20 3h7v4h4v8h-4v5h-7v-4h5V8h-5z" fill="#f9db7f" stroke="#736ab8" strokeWidth="1"/><path d="M4 24v-5h4v-4h7v-3h7v4h4v3h7v4h3v4H7v-3z" fill="#f8f5ff" stroke="#7565bd" strokeWidth="1.3"/><path d="M34 5v6m-3-3h6M8 7v6m-3-3h6" stroke="#a569bd"/></svg>}

export function DreamJournal({notes,illustrated=false,radio=false}:{notes:DreamNote[];illustrated?:boolean;radio?:boolean}){
  const [page,setPage]=useState(0)
  const paper=useRef<HTMLElement>(null)
  const tap=useRef<{x:number;y:number;moved:boolean}|null>(null)
  const index=Math.min(page,notes.length)
  const note=index?notes[index-1]:undefined
  const date=note&&new Date(note.createdAt)
  function turn(next:number){
    const target=Math.max(0,Math.min(notes.length,next))
    if(target===index)return
    setPage(target)
    paper.current?.closest('.qj-main')?.scrollTo({top:0})
  }
  return <div className="dream-journal" data-dream-illustrated={illustrated||undefined} data-dream-radio={radio||undefined} onKeyDown={event=>{
    if(event.key==='ArrowLeft'&&index>0){event.preventDefault();turn(index-1)}
    if(event.key==='ArrowRight'&&index<notes.length){event.preventDefault();turn(index+1)}
  }}>
    <article ref={paper} className="dream-journal-paper phone-memory-dream-page"
      data-dream-cover={!note} onPointerDown={event=>{
        tap.current=event.isPrimary&&event.button===0?{x:event.clientX,y:event.clientY,moved:false}:null
      }} onPointerMove={event=>{
        const start=tap.current
        if(start&&Math.hypot(event.clientX-start.x,event.clientY-start.y)>8)start.moved=true
      }} onPointerCancel={()=>{tap.current=null}}
      onClick={event=>{
        const start=tap.current
        tap.current=null
        if(!start||start.moved||window.getSelection()?.toString()||
          (event.target instanceof Element&&event.target.closest('button')))return
        const bounds=event.currentTarget.getBoundingClientRect()
        turn(note?index+(event.clientX>=bounds.left+bounds.width/2?1:-1):1)
      }} aria-label={note?'梦境正文':'夜梦回响封面'}>
      {note?<>
        <header>
          {date&&Number.isFinite(date.getTime())?<time dateTime={date.toISOString()}>{dreamDate.format(date)}，{dreamWeekday.format(date)}</time>:<span>未记日期</span>}
          {radio&&<RadioMoon/>}
        </header>
        {illustrated&&<DreamDrawings index={index}/>}
        <p className="dream-journal-content"><DreamText text={note.monologue?.trim()?note.monologue:note.summary}/></p>
        <footer>
          <small>{note.kind==='local-sketch'?'旧本机夜记 · 非真实记忆':'梦中想象，非真实记忆'}</small>
          <span className="dream-journal-page-number" aria-label={'第 '+index+' 页'}>{String(index).padStart(2,'0')}</span>
        </footer>
      </>:<>
        {radio?<RadioMoon/>:illustrated?<DreamDrawings cover index={0}/>:<svg className="dream-journal-mark" viewBox="0 0 150 100" fill="none" aria-hidden="true">
          <path d="M86 13c-18 6-25 25-15 40 8 12 23 15 36 8-11 16-35 19-49 3C42 47 53 17 76 13c3-.6 7-.7 10 0Z"/>
          <path d="M96 24v17m-8-8h16m12 11v9m-4.5-4.5h9M22 85c9-19 19-22 40-22m-31 9c-1-7-5-12-11-14 0 7 3 12 11 14Zm9-5c2-7 9-10 14-8-3 5-8 8-14 8Zm-16 17c8-4 15-3 19 1-7 3-13 1-19-1Zm77-7c10 1 19-2 26-10m-10 9c7 4 13 3 17 0-4-3-10-3-17 0Z"/>
        </svg>}
        <h2>{radio?'夜梦回响':'夜梦回响'}</h2>
        <p>{radio?'晴空电台 · 夜间记录':illustrated?'把梦里遇见的小东西画下来。':notes.length?'一册枕边的梦记。':'今夜的纸页还空着。'}</p>
        {illustrated&&!notes.length&&<p className="dream-illustrated-empty">今夜的纸页还空着。</p>}
      </>}
      {notes.length>0&&!note&&<button type="button" className="dream-journal-open dream-journal-key" onClick={()=>turn(1)}>{illustrated?'翻开画集':'翻开日记'}</button>}
      {index>0&&<button type="button" className="dream-journal-key" aria-label={index===1?'回到封面':'上一页'} onClick={()=>turn(index-1)}>{index===1?'回到封面':'上一页'}</button>}
      {index>0&&index<notes.length&&<button type="button" className="dream-journal-key" aria-label="下一页" onClick={()=>turn(index+1)}>下一页</button>}
    </article>
  </div>
}
