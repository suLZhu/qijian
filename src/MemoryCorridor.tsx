import {useEffect,useMemo,useRef,useState} from 'react'
import {Capacitor} from '@capacitor/core'
import {IconBack,IconCalendar,IconChevronRight,IconClose,IconSearch} from './icons'
import type {MemoryRecord} from './memoryGovernance'
import {corridorRecordDate,groupCorridorMemories} from './memoryCorridor.mjs'
import './MemoryCorridor.css'

const MAX_RESULTS=20
const shortDateFormatter=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric'})

export function MemoryCorridor({records,onOpen}:{records:MemoryRecord[];onOpen:(id:string)=>void}){
  const [search,setSearch]=useState('')
  const [month,setMonth]=useState('')
  const [openMonth,setOpenMonth]=useState<string|null>(null)
  const [shown,setShown]=useState(MAX_RESULTS)
  const [canvasReady,setCanvasReady]=useState(false)
  // Native WebView (notably on emulators) can successfully create WebGL2
  // yet composite its transparent canvas as a solid white rectangle.
  const preferPaper=Capacitor.getPlatform()==='android'
  const searchInput=useRef<HTMLInputElement>(null)
  const scrollAnchor=useRef<HTMLDivElement>(null)
  const scene=useRef<HTMLDivElement>(null)
  const sceneApi=useRef<ReturnType<typeof import('./memoryCorridorScene')['mountCorridorScene']>>(undefined)
  const neighbors=useRef({hasPrevious:false,hasNext:false})
  const swipeStart=useRef<{x:number;y:number}|null>(null)
  const suppressWindow=useRef(false)
  const monthOptions=useMemo(()=>groupCorridorMemories(records),[records])
  const groups=useMemo(()=>search.trim()?groupCorridorMemories(records,search):monthOptions,[monthOptions,records,search])
  const activeIndex=Math.max(0,groups.findIndex(group=>group.key===month))
  const active=groups[activeIndex],previous=groups[activeIndex-1],next=groups[activeIndex+1]
  const withResults=groups.length>0
  const searched=search.trim().length>0
  const showingMonth=openMonth===active?.key
  const results=showingMonth?active?.records??[]:searched?groups.flatMap(group=>group.records):[]
  const hasPrevious=!!previous,hasNext=!!next

  useEffect(()=>{
    const node=scene.current
    setCanvasReady(false)
    if(preferPaper||!node||!withResults)return
    let disposed=false
    import('./memoryCorridorScene').then(({mountCorridorScene})=>{
      if(disposed)return
      sceneApi.current=mountCorridorScene(node,neighbors.current,setCanvasReady)
    }).catch(()=>{if(!disposed)setCanvasReady(false)})
    return()=>{disposed=true;sceneApi.current?.dispose();sceneApi.current=undefined}
  },[preferPaper,withResults])
  useEffect(()=>{
    neighbors.current={hasPrevious,hasNext}
    sceneApi.current?.setNeighbors(neighbors.current)
  },[hasPrevious,hasNext])

  function selectMonth(key:string,open=false){
    const to=groups.findIndex(group=>group.key===key)
    if(to>=0)sceneApi.current?.glide(Math.sign(to-activeIndex))
    setMonth(key)
    setOpenMonth(open?key:null)
    setShown(MAX_RESULTS)
  }
  function updateSearch(value:string){
    setSearch(value)
    setMonth('')
    setOpenMonth(null)
    setShown(MAX_RESULTS)
  }
  function step(delta:number){
    const target=groups[activeIndex+delta]
    if(target)selectMonth(target.key)
  }

  return <div className="memory-corridor">
    <div className="memory-corridor-tools">
      <div className="memory-corridor-field">
        <IconSearch size={16}/>
        <input ref={searchInput} type="search" aria-label="搜索记忆" placeholder="搜索记忆" value={search} onChange={e=>updateSearch(e.target.value)}/>
        {search&&<button type="button" aria-label="清空搜索" data-icon-action="" onClick={()=>{updateSearch('');searchInput.current?.focus()}}><IconClose size={16}/></button>}
      </div>
      <label className="memory-corridor-field memory-corridor-month">
        <IconCalendar size={16}/>
        <select aria-label="按日期查看记忆" value={showingMonth?active?.key??'':''} disabled={!withResults} onChange={e=>selectMonth(e.target.value,!!e.target.value)}>
          <option value="">按日期</option>
          {groups.map(group=><option key={group.key} value={group.key}>{group.label}</option>)}
        </select>
      </label>
    </div>
    {active?<div
      className="memory-corridor-stage" data-webgl={canvasReady||undefined} data-window-date={active.key}
      role="group" aria-label="按月份翻阅的记忆窗"
      onKeyDown={event=>{
        if(event.key!=='ArrowLeft'&&event.key!=='ArrowRight')return
        event.preventDefault();step(event.key==='ArrowLeft'?-1:1)
      }}
      onTouchStart={event=>{
        const point=event.touches.length===1?event.touches[0]:null
        suppressWindow.current=false
        swipeStart.current=point?{x:point.clientX,y:point.clientY}:null
      }}
      onTouchCancel={()=>{swipeStart.current=null}}
      onTouchEnd={event=>{
        const start=swipeStart.current,end=event.changedTouches[0]
        swipeStart.current=null
        if(!start||!end)return
        const dx=end.clientX-start.x,dy=end.clientY-start.y
        if(Math.abs(dx)>35&&Math.abs(dx)>Math.abs(dy)*1.25){suppressWindow.current=true;step(dx<0?1:-1)}
      }}
    >
      {!preferPaper&&<div className="memory-corridor-canvas" aria-hidden="true" ref={scene}/>}
      {([previous,active,next] as const).map((group,position)=>{
        if(!group)return <span key={position} aria-hidden="true"/>
        const center=position===1
        return <button type="button" key={position} className="memory-corridor-window" data-current={center||undefined}
          aria-label={group.label+'，'+group.records.length+' 条记忆'}
          aria-expanded={center?openMonth===group.key:undefined}
          onClick={event=>{
            if(suppressWindow.current&&event.detail!==0){suppressWindow.current=false;return}
            if(center&&openMonth===group.key){setOpenMonth(null);return}
            selectMonth(group.key,true)
            if(searched)scrollAnchor.current?.scrollIntoView({block:'nearest'})
          }}>
          <span className="memory-corridor-arch" aria-hidden="true"><i/><i/></span>
          <span className="memory-corridor-caption">{group.label}<small>{group.records.length} 条</small></span>
        </button>
      })}
    </div>:<p className="memory-corridor-empty">{searched?'没有找到相符的记忆。':'还没有留下记忆。'}</p>}
    {groups.length>1&&<nav className="memory-corridor-nav" aria-label="记忆月份">
      <button type="button" data-icon-action="" aria-label="更新的月份" onClick={()=>step(-1)} disabled={!hasPrevious}><IconBack size={16}/></button>
      <small aria-live="polite" aria-label={active.label+'，第 '+(activeIndex+1)+' 页，共 '+groups.length+' 页'}>{activeIndex+1} / {groups.length}</small>
      <button type="button" data-icon-action="" aria-label="更早的月份" onClick={()=>step(1)} disabled={!hasNext}><IconChevronRight size={16}/></button>
    </nav>}
    {!!results.length&&<div ref={scrollAnchor} className="memory-corridor-results">
      <h3>{showingMonth?active?.label+'的记忆':'搜索结果 · '+results.length+' 条'}</h3>
      <ul>{results.slice(0,shown).map(record=>{
        const date=corridorRecordDate(record)
        return <li key={record.id}>
        <button onClick={()=>onOpen(record.id)} type="button">
          <span>{record.title||'未命名记忆'}<small>{record.summary||record.content}</small></span>
          {date?<time dateTime={date.toISOString()}>{shortDateFormatter.format(date)}</time>:<span/>}<IconChevronRight size={14}/>
        </button>
      </li>})}</ul>
      {shown<results.length&&<button type="button" className="memory-corridor-more" onClick={()=>setShown(shown+MAX_RESULTS)}>显示更多</button>}
    </div>}
  </div>
}
