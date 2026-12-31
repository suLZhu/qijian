import {useEffect,useLayoutEffect,useMemo,useRef,useState,type CSSProperties} from 'react'
import {IconClose,IconSearch,IconBack,IconChevronRight,IconMoon,IconSun,IconCalendar,IconChevronDown} from './icons'
export type MemoryRecord={id:string;title?:string;summary?:string;content?:string;createdAt?:string|number;anchor?:{sessionId?:string;messageId?:string;at?:string;quote?:string}|null;state?:string;level?:string;currentState?:string}
import {corridorRecordDate,groupCorridorMemories,corridorSceneFor} from './memoryCorridor.mjs'
import {SoftSelect} from './SoftSelect'
import {pushBackHandler} from './backStack.mjs'
import {MemoryRoadArt,ROAD_TRAVEL_MS} from './MemoryRoadArt'
import './MemoryCorridor.css'

const titleOf=(record:MemoryRecord)=>record.title||'未命名记忆'
function captionOf(value:string){
  // Imported notes often begin with a timestamp already shown on the card.
  // Strip it in the preview only; the source and full record stay intact.
  return value.trim().replace(/^\s*[【\[]?\d{4}(?:年\d{1,2}月\d{1,2}日|[-/.]\d{1,2}[-/.]\d{1,2})(?:[T\s]+\d{1,2}:\d{2}(?::\d{2})?(?:\s*[-–—至]\s*\d{1,2}:\d{2}(?::\d{2})?)?(?:Z|[+-]\d{2}:?\d{2})?)?[】\]]?[\s，,、：:｜|，;；]*/u,'')
    .replace(/\s+/gu,' ').trim()
}
const seasonalLabel={winter:'冬日雪路',spring:'春日出发',summer:'夏日晴游',autumn:'秋日漫行'} as const
export function MemoryCorridor({records,onOpen}:{records:MemoryRecord[];onOpen:(id:string)=>void}){
  const [search,setSearch]=useState('')
  const [searchOpen,setSearchOpen]=useState(false)
  const [dateOpen,setDateOpen]=useState(false)
  const [noteOpen,setNoteOpen]=useState(false)
  const noteDialog=useRef<HTMLDialogElement>(null)
  const [travel,setTravel]=useState(false)
  const dateDialog=useRef<HTMLDialogElement>(null)
  const dateButton=useRef<HTMLButtonElement>(null)
  const [now,setNow]=useState(()=>new Date())
  useEffect(()=>{
    let timer:number|undefined
    const sync=()=>{
      window.clearInterval(timer)
      if(document.hidden){setTravel(false);return}
      setNow(new Date())
      timer=window.setInterval(()=>setNow(new Date()),60_000)
    }
    sync()
    document.addEventListener('visibilitychange',sync)
    return()=>{window.clearInterval(timer);document.removeEventListener('visibilitychange',sync)}
  },[])
  const [position,setPosition]=useState({month:'',day:0,page:0})
  const searchInput=useRef<HTMLInputElement>(null)
  const stageRef=useRef<HTMLDivElement>(null)
  const toolbarRef=useRef<HTMLDivElement>(null)
  const [carCeiling,setCarCeiling]=useState<number|undefined>(undefined)
  const [frozenHeight,setFrozenHeight]=useState<number|null>(null)
  const groups=useMemo(()=>groupCorridorMemories(records,search.trim())
    .map(group=>({...group,records:[...group.records].reverse()})),[records,search])
  const groupIndex=Math.max(0,groups.findIndex(group=>group.key===position.month))
  const active=groups[groupIndex]
  // Presentation-only grouping. Keep the same filtered records and date resolver;
  // each local calendar day is one station, even when it holds many records.
  const days=useMemo(()=>{
    const buckets=new Map<string,{key:string;date:Date|null;records:MemoryRecord[]}>()
    for(const record of active?.records||[]){
      const date=corridorRecordDate(record)
      const key=date?String(date.getDate()):'undated'
      if(!buckets.has(key))buckets.set(key,{key,date,records:[]})
      buckets.get(key)!.records.push(record)
    }
    return Array.from(buckets.values())
  },[active])
  const index=active?.key===position.month?Math.max(0,Math.min(position.day,days.length-1)):0
  const day=days[index]
  const page=active?.key===position.month?Math.max(0,Math.min(position.page,(day?.records.length||1)-1)):0
  const current=day?.records[page],date=current?corridorRecordDate(current):null
  const captionTitle=current?captionOf(titleOf(current)):''
  const fullCaption=current?captionOf(current.summary&&captionOf(current.summary)!==captionTitle?current.summary:current.content||current.summary||''):''
  const caption=captionTitle&&fullCaption.startsWith(captionTitle)&&fullCaption!==captionTitle
    ?fullCaption.slice(captionTitle.length).replace(/^[\s，。:：；、]+/u,''):fullCaption
  const atEnd=Boolean(day&&index===days.length-1)
  const atLastPage=Boolean(day&&page===day.records.length-1)
  const nextMonth=active?.key!=='undated'&&groupIndex>0?groups[groupIndex-1]:undefined
  const previousMonth=active?groups[groupIndex+1]:undefined
  const searched=search.trim().length>0
  const scene=useMemo(()=>corridorSceneFor(active?.key,now),[active?.key,now])
  // Keep the first visible station above the toolbar on short screens; all
  // points remain on the painted road and use the exact same crop transform.
  useLayoutEffect(()=>{
    const stage=stageRef.current,note=toolbarRef.current
    if(!stage||!note||searchOpen)return
    const measure=()=>{
      const rect=stage.getBoundingClientRect(),card=note.getBoundingClientRect()
      const scale=Math.max(rect.width/470,rect.height/836)
      if(!scale)return
      const ceiling=(card.top-rect.top+(836*scale-rect.height)/2-34*scale)/scale
      setCarCeiling(Math.round(ceiling))
    }
    measure()
    const observer=new ResizeObserver(measure)
    observer.observe(stage);observer.observe(note)
    return()=>observer.disconnect()
  },[searchOpen])

  function selectDay(target:number){
    if(active&&target>=0&&target<days.length)setPosition({month:active.key,day:target,page:0})
  }
  function walk(delta:number){setTravel(false);selectDay(index+delta)}
  function openStation(target:number){setTravel(false);if(target!==index)selectDay(target);setNoteOpen(true)}
  function closeNote(){noteDialog.current?.close();setNoteOpen(false)}
  useEffect(()=>{
    if(!noteOpen)return
    const el=noteDialog.current
    if(el&&!el.open)el.showModal()
    const unregister=pushBackHandler(()=>{closeNote();return true})
    return()=>{unregister();if(el?.open)el.close()}
  },[noteOpen])
  function turnPage(delta:number){
    setTravel(false)
    if(active&&day&&page+delta>=0&&page+delta<day.records.length)setPosition({month:active.key,day:index,page:page+delta})
  }
  function selectMonth(month:string){setTravel(false);setPosition({month,day:0,page:0})}
  function updateSearch(value:string){setTravel(false);setSearch(value);setPosition({month:'',day:0,page:0})}
  function showRecord(id:string){setTravel(false);onOpen(id)}
  // Start the first journey on the tap itself instead of looking inert for
  // five seconds. Subsequent stops keep their full dwell; one timer per
  // station, independent of record-array identity or unrelated parent renders.
  const activeMonth=active?.key
  const activeDay=day?.key
  useEffect(()=>{
    if(!travel||!activeMonth||!activeDay||document.hidden||searchOpen||dateOpen||noteOpen)return
    const timer=window.setTimeout(()=>{
      if(document.hidden||atEnd){setTravel(false);return}
      setPosition({month:activeMonth,day:index+1,page:0})
    },atEnd?ROAD_TRAVEL_MS:5000)
    return()=>window.clearTimeout(timer)
  },[travel,activeMonth,activeDay,index,atEnd,searchOpen,dateOpen,noteOpen])
  function toggleTravel(){
    if(travel){setTravel(false);return}
    if(!active||days.length<2||document.hidden)return
    setPosition({month:active.key,day:atEnd?0:index+1,page:0})
    setTravel(true)
  }
  const total=days.length
  const roadStations=useMemo(()=>days.map(station=>({key:station.key,label:station.date?station.date.getMonth()+1+'月'+station.date.getDate()+'日':'日期未知',count:station.records.length})),[days])
  function toggleSearch(){
    setTravel(false)
    if(searchOpen){setSearchOpen(false);setFrozenHeight(null);return}
    setFrozenHeight(stageRef.current?.getBoundingClientRect().height||null)
    setSearchOpen(true)
    searchInput.current?.focus()
  }
  useEffect(()=>{if(searchOpen)searchInput.current?.focus()},[searchOpen])
  useEffect(()=>searchOpen?pushBackHandler(()=>{setSearchOpen(false);setFrozenHeight(null);return true}):undefined,[searchOpen])
  function closeDate(){dateDialog.current?.close();setDateOpen(false);dateButton.current?.focus({preventScroll:true})}
  useEffect(()=>{
    if(!dateOpen)return
    const el=dateDialog.current
    if(el&&!el.open)el.showModal()
    const unregister=pushBackHandler(()=>{closeDate();return true})
    return()=>{unregister();if(el?.open)el.close()}
  },[dateOpen])
  return <div className="memory-corridor" data-night={scene.night?true:undefined}>
    <div ref={stageRef} className="memory-corridor-stage" tabIndex={0} role="group" aria-label="四季记忆公路，使用方向键选择记忆"
      data-season={scene.season} data-month={scene.month} data-night={scene.night?true:undefined}
      style={frozenHeight?{'--trip-art-height':frozenHeight+'px'} as CSSProperties:undefined}
      onKeyDown={e=>{
        if(!['ArrowLeft','ArrowRight','ArrowDown','ArrowUp'].includes(e.key))return
        e.preventDefault();walk(e.key==='ArrowLeft'||e.key==='ArrowDown'?-1:1)
      }}>
      <MemoryRoadArt scene={scene} maxCarY={carCeiling} progress={total>1?index/(total-1):0} stations={roadStations} selected={index} onStation={openStation}/>
    </div>
    <span className="memory-trip-weather">{scene.night?<IconMoon size={15}/>:<IconSun size={15}/>}<span>{seasonalLabel[scene.season]} · {scene.night?'夜色':'白昼'}</span></span>
    <div className="memory-trip-bottom">
      {!current&&<p className="memory-corridor-empty">{searched?'没有找到相符的记忆。':'还没有留下记忆。'}</p>}
      {noteOpen&&current&&<dialog ref={noteDialog} className="memory-trip-note-dialog" aria-label="当天回忆"
        onCancel={e=>{e.preventDefault();closeNote()}} onClick={e=>{if(e.target===e.currentTarget)closeNote()}}>
      <section className="memory-trip-note" aria-label="旅途日记本" data-record-id={current.id}>
        <button type="button" className="memory-trip-note-close" data-icon-action="" aria-label="关闭当天回忆" onClick={closeNote}><IconClose size={18}/></button>
        <span className="memory-trip-binding" aria-hidden="true">{Array.from({length:6},(_,n)=><i key={n}/>)}</span>
        <header className="memory-trip-note-head">
          <span>{date?<time dateTime={date.toISOString()}>{date.getFullYear()}年{date.getMonth()+1}月{date.getDate()}日</time>:<span>{current?'日期未知':'旅途待续'}</span>}</span>
          <span className="memory-trip-stamp" aria-hidden="true">栖间<br/><small>TRIP</small></span>
        </header>
        {current?<button type="button" className="memory-trip-text" aria-label={'打开记忆：'+titleOf(current)} onClick={()=>showRecord(current.id)}>
          <span className="memory-trip-copy" aria-live="polite">
            <strong>{captionTitle||'一段记忆'}</strong>
            {caption&&caption!==captionTitle&&<span className="memory-trip-excerpt">{caption}</span>}
          </span>
          <IconChevronRight size={20}/>
        </button>:<p className="memory-corridor-empty">{searched?'没有找到相符的记忆。':'还没有留下记忆。'}</p>}
        {day&&day.records.length>1&&<div className="memory-trip-pages" aria-label="当天记忆翻页">
          <button type="button" data-icon-action="" aria-label="上一条记忆" disabled={page===0} onClick={()=>turnPage(-1)}><IconBack size={14}/></button>
          <span>当天 {page+1} / {day.records.length} 条</span>
          <button type="button" data-icon-action="" aria-label="下一条记忆" disabled={atLastPage} onClick={()=>turnPage(1)}><IconChevronRight size={14}/></button>
        </div>}
        <footer className="memory-trip-controls">
          <button type="button" aria-label="上一站" disabled={!current||index===0} onClick={()=>walk(-1)}>‹ 上一站</button>
          <span>第 {current?index+1:0} / {total} 站</span>
          <button type="button" aria-label="下一站" disabled={!current||atEnd} onClick={()=>walk(1)}>下一站 ›</button>
        </footer>
      </section></dialog>}
      <div ref={toolbarRef} className="memory-trip-toolbar">
        {!searchOpen&&<button type="button" className="memory-trip-travel" aria-pressed={travel} disabled={!active||total<2}
          onClick={toggleTravel}><i className="memory-trip-play" data-playing={travel||undefined} aria-hidden="true"/><span>{travel?'暂停旅行':'自动旅行'}</span></button>}
        <div className="memory-corridor-search" data-open={searchOpen||undefined}>
          <button type="button" aria-label="搜索记忆" aria-expanded={searchOpen} onClick={toggleSearch}><IconSearch size={17}/>{!searchOpen&&<span>搜索</span>}</button>
          {searchOpen&&<>
            <input ref={searchInput} type="search" aria-label="搜索记忆" value={search} placeholder="一起走过的日子"
              onChange={e=>updateSearch(e.target.value)}/>
            {search&&<button type="button" data-icon-action="" aria-label="清空搜索" onClick={()=>{updateSearch('');searchInput.current?.focus()}}><IconClose size={16}/></button>}
          </>}
        </div>
        {!searchOpen&&<button ref={dateButton} type="button" className="memory-trip-date" aria-label="选择日期"
          aria-haspopup="dialog" aria-expanded={dateOpen} disabled={!active}
          onClick={()=>{setTravel(false);setDateOpen(true)}}><IconCalendar size={15}/><span>{active?.label.replace(/ /g,'')||'选择日期'}</span><IconChevronDown size={12}/></button>}
      </div>
      {dateOpen&&<dialog ref={dateDialog} className="memory-trip-date-dialog" aria-label="选择旅行日期"
        onCancel={e=>{e.preventDefault();closeDate()}} onClick={e=>{if(e.target===e.currentTarget)closeDate()}}>
        <section>
          <header><strong>选择旅行日期</strong><button type="button" data-icon-action="" aria-label="关闭日期" onClick={closeDate}><IconClose size={18}/></button></header>
          <div className="memory-trip-month">
            <button type="button" className="memory-month-step" data-icon-action="" aria-label="上个月" disabled={!previousMonth} onClick={()=>previousMonth&&selectMonth(previousMonth.key)}><IconBack size={18}/></button>
            <span data-soft-select-anchor className="memory-month-select">
              <SoftSelect ariaLabel="选择月份与日期" placeholder="切换月份" value={active?.key||''} disabled={!active}
                options={groups.map(group=>({value:group.key,label:group.label.replace(/ /g,'')}))}
                onChange={selectMonth}/>
            </span>
            <button type="button" className="memory-month-step" data-icon-action="" aria-label="下个月" disabled={!nextMonth} onClick={()=>nextMonth&&selectMonth(nextMonth.key)}><IconChevronRight size={18}/></button>
          </div>
          <div className="memory-trip-days" aria-label="有记忆的日期">
            {days.map((station,n)=><button type="button" key={station.key} aria-pressed={n===index}
              aria-label={(station.date?station.date.getDate()+'日':'日期未知')+'，'+station.records.length+'条记忆'}
              onClick={()=>{selectDay(n);closeDate()}}><b>{station.date?station.date.getDate()+'日':'未知'}</b><small>{station.records.length} 条</small></button>)}
          </div>
        </section>
      </dialog>}
    </div>
  </div>
}
