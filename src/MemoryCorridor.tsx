import {useId,useMemo,useRef,useState,type CSSProperties} from 'react'
import {IconBack,IconCalendar,IconChevronRight,IconClose,IconSearch} from './icons'
import type {MemoryRecord} from './memoryGovernance'
import {corridorRecordDate,groupCorridorMemories} from './memoryCorridor.mjs'
import './MemoryCorridor.css'

const PER_FLIGHT=5
const coordinates=(position:number)=>({x:62+position*50,y:249-position*44})
const shortDate=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric'})
const fullDate=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'long',day:'numeric'})
const titleOf=(record:MemoryRecord)=>record.title||'未命名记忆'

function Scenery({count,offset,active}:{count:number;offset:number;active:number}){
  const id=useId()
  return <svg className="memory-stairs-art" viewBox="0 0 324 305" aria-hidden="true">
    <defs>
      <linearGradient id={id+'fade'} x1="0" x2="0" y1="0" y2="1" gradientUnits="objectBoundingBox">
        <stop offset="0%" stopColor="var(--stairs-edge)" stopOpacity=".57"/>
        <stop offset="100%" stopColor="var(--stairs-edge)" stopOpacity="0"/>
      </linearGradient>
    </defs>
    <g className="memory-stairs-sky">
      <circle cx="231" cy="62" r="48"/><circle cx="231" cy="62" r="58" fill="none" stroke="currentColor" opacity=".35"/>
      <path d="M13 236 85 150l51 57M192 177l48-58 73 77M12 266h303M25 278h160" fill="none" stroke="currentColor" strokeWidth=".65"/>
      <path d="M34 92h59m-46 9h60m144 87h53m-50 8h32M38 160h16m-8-8v16M275 107h12m-6-6v12" fill="none" stroke="currentColor" strokeWidth="1" strokeLinecap="round"/>
    </g>
    {Array.from({length:count},(_,i)=>count-i-1).map(i=>{
      const {x,y}=coordinates(i)
      return <g key={i} transform={`translate(${x} ${y})`} className="memory-stairs-block" data-active={i===active||undefined}>
        <path className="stairs-depth" d="M-43 0 0 18 43 0v27L0 46l-43-19z"/>
        <path d={`M-43 10 0 29v${73+i*21}l-43-18z`} fill={`url(#${id}fade)`} opacity=".45"/>
        <path className="stairs-side" d="M0 18 43 0v18L0 36z"/>
        <path className="stairs-top" d="M-43 0 0-18 43 0 0 18z"/>
        <path d="M-30 1 0 14 31 1M8 21l20-8" className="stairs-engraving"/>
        <text x="0" y="4" textAnchor="middle">{String(offset+i+1).padStart(2,'0')}</text>
      </g>
    })}
  </svg>
}
const pointStyle=(i:number):CSSProperties=>{
  const p=coordinates(i)
  return {left:(p.x/324*100)+'%',top:(p.y/305*100)+'%'}
}
export function MemoryCorridor({records,onOpen}:{records:MemoryRecord[];onOpen:(id:string)=>void}){
  const [search,setSearch]=useState('')
  const [position,setPosition]=useState({month:'',index:0})
  const searchInput=useRef<HTMLInputElement>(null)
  const all=useMemo(()=>groupCorridorMemories(records),[records])
  const groups=useMemo(()=>search.trim()?groupCorridorMemories(records,search):all,[all,records,search])
  const groupIndex=Math.max(0,groups.findIndex(group=>group.key===position.month))
  const active=groups[groupIndex]
  const index=active?.key===position.month?Math.min(position.index,active.records.length-1):0
  const flight=Math.floor(index/PER_FLIGHT)*PER_FLIGHT
  const steps=active?.records.slice(flight,flight+PER_FLIGHT)??[]
  const current=active?.records[index],date=current?corridorRecordDate(current):null
  const total=useMemo(()=>groups.reduce((sum,group)=>sum+group.records.length,0),[groups])
  const searched=search.trim().length>0
  function walk(delta:number){
    if(!active)return
    const target=index+delta
    if(target>=0&&target<active.records.length){setPosition({month:active.key,index:target});return}
    const next=groups[groupIndex+delta]
    if(next)setPosition({month:next.key,index:delta<0?next.records.length-1:0})
  }
  function updateSearch(value:string){setSearch(value);setPosition({month:'',index:0})}

  return <div className="memory-corridor">
    <div className="memory-corridor-tools">
      <div className="memory-corridor-field">
        <IconSearch size={16}/>
        <input ref={searchInput} type="search" aria-label="搜索记忆" placeholder="搜索记忆" value={search} onChange={e=>updateSearch(e.target.value)}/>
        {search&&<button type="button" aria-label="清空搜索" data-icon-action="" onClick={()=>{updateSearch('');searchInput.current?.focus()}}><IconClose size={16}/></button>}
      </div>
      <label className="memory-corridor-field">
        <IconCalendar size={16}/>
        <select aria-label="按日期查看记忆" value={active?.key??''} disabled={!active} onChange={e=>setPosition({month:e.target.value,index:0})}>
          {!active&&<option value="">按日期</option>}
          {groups.map(group=><option key={group.key} value={group.key}>{group.label}</option>)}
        </select>
      </label>
    </div>
    {active&&current?<><div className="memory-stairs-stage" data-window-date={active.key}
      tabIndex={0} role="group" aria-label="记忆台阶，使用方向键行走"
      onKeyDown={e=>{
        if(!['ArrowLeft','ArrowRight','ArrowDown','ArrowUp'].includes(e.key))return
        e.preventDefault()
        walk(e.key==='ArrowLeft'||e.key==='ArrowDown'?-1:1)
      }}>
      <Scenery count={steps.length} offset={flight} active={index-flight}/>
      <p className="memory-stairs-map-label">{active.key==='undated'?'未标日期':active.key}<small>{searched?'搜索 · '+total+' 条':'一阶，一段记忆'}</small></p>
      <div className="memory-stairs-traveler" style={pointStyle(index-flight)} aria-hidden="true">
        <svg viewBox="0 0 40 58">
          <ellipse cx="20" cy="53" rx="11" ry="3" fill="var(--stairs-edge)" opacity=".32"/>
          <path d="M16 42v9m8-10 1 9" fill="none" stroke="var(--text-primary)" strokeWidth="2.8" strokeLinecap="round"/>
          <path d="M5 43c3-9 6-19 12-23h7c6 6 7 16 11 24-7 5-20 4-30-1Z" fill="var(--stairs-cloak)" stroke="var(--stairs-ink)" strokeWidth="1.2" strokeLinejoin="round"/>
          <path d="M13 22c-4-3-5-10 1-15l7-4 8 8c3 8-1 13-8 13z" fill="var(--stairs-top)" stroke="var(--stairs-ink)" strokeWidth="1.2"/>
          <path d="M18 18c-3-7 1-10 7-8l3 5c-.5 4-4 6-8 5z" fill="var(--stairs-ink)"/>
          <path d="m9 34 6-12 14 1" fill="none" stroke="var(--stairs-top)" strokeWidth="1.7" strokeLinecap="round"/>
          <path d="m28 35 7-2v7l-7 2z" fill="var(--stairs-top)" stroke="var(--stairs-ink)" strokeWidth="1"/>
        </svg>
      </div>
      {steps.map((record,i)=>{
        const selected=record.id===current.id
        const recordDate=corridorRecordDate(record)
        return <button key={record.id} className="memory-stair-target" type="button"
          data-record-id={record.id} aria-current={selected?'step':undefined} style={pointStyle(i)}
          aria-label={(selected?'打开':'走到')+'第 '+(flight+i+1)+' 阶：'+titleOf(record)+(recordDate?'，'+shortDate.format(recordDate):'')}
          onClick={()=>selected?onOpen(record.id):setPosition({month:active.key,index:flight+i})}/>
      })}
    </div>
    <div className="memory-stairs-reading">
      <button type="button" data-icon-action="" aria-label="往回走一阶" disabled={groupIndex===0&&index===0} onClick={()=>walk(-1)}><IconBack size={17}/></button>
      <button className="memory-stairs-detail" type="button" aria-label={'打开记忆：'+titleOf(current)} onClick={()=>onOpen(current.id)}>
        <span aria-live="polite"><strong>{titleOf(current)}</strong><small>{date?<time dateTime={date.toISOString()}>{fullDate.format(date)}</time>:'日期未知'} · {index+1}/{active.records.length} 阶</small></span>
      </button>
      <button type="button" data-icon-action="" aria-label="往上走一阶" disabled={groupIndex===groups.length-1&&index===active.records.length-1} onClick={()=>walk(1)}><IconChevronRight size={17}/></button>
    </div></>:<p className="memory-corridor-empty">{searched?'没有找到相符的记忆。':'还没有留下记忆。'}</p>}
  </div>
}
