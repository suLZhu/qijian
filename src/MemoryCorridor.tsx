import {useId,useMemo,useRef,useState,type CSSProperties} from 'react'
import {IconBack,IconCalendar,IconChevronRight,IconClose,IconSearch} from './icons'
import type {MemoryRecord} from './memoryGovernance'
import {corridorRecordDate,groupCorridorMemories} from './memoryCorridor.mjs'
import {SoftSelect} from './SoftSelect'
import './MemoryCorridor.css'

const PER_FLIGHT=10
const coordinates=(i:number, count:number)=>{
  if(count<=5)return {x:62+i*50+(5-count)*15,y:249-i*44-(5-count)*24}
  return i<5?{x:55+i*50,y:248-i*14}:{x:272-(i-5)*46,y:143-(i-5)*15}
}
const shortDate=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric'})
const fullDate=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'long',day:'numeric'})
const titleOf=(record:MemoryRecord)=>record.title||'未命名记忆'

function Scenery({count,offset,active,total,houseCount}:{count:number;offset:number;active:number;total:number;houseCount:number}){
  const dense=count>5, tread=dense?30:40, depth=dense?12:16
  const roof=offset+count===total?coordinates(count-1,count):null
  const towerHeight=37+Math.min(houseCount,12)*3
  const lintel=214-towerHeight
  const route=Array.from({length:count},(_,i)=>{const p=coordinates(i,count);return `${p.x},${p.y}`}).join(' ')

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
    <g className="memory-house">
      <path className="house-shadow" d="M22 260 145 214 310 247 186 299Z"/>
      <path className="house-platform" d="M22 252 145 207 310 239 186 287Z"/>
      <path className="house-side" d="M22 252 186 287 310 239v12l-124 48-164-35z"/>
      <path className="house-trim" d="M34 254l151 31 113-43m-99 29 73-28"/>
      <path className="house-face" d="M98 222v-43l92-39 73 23v63l-73 36z"/>
      <path className="house-side" d="M190 190l73-27v63l-73 36z"/>
      <path className="house-platform" d="M98 179l92-39 73 23-73 27z"/>
      <path className="house-door" d="M119 231v-23q12-18 24 5v23m18 7v-22q10-13 20 6v22"/>
      <path className="house-window" d="m203 212 12-5v13l-12 6z m25-11 11-5v13l-11 5z"/>
      {houseCount>3&&<g>
        <path className="house-face" d={`M199 218V${lintel}l27-13 32 10v${towerHeight+10}l-32 17z`}/>
        <path className="house-side" d={`M226 231v${-(towerHeight+10)}l32-13v${towerHeight+6}z`}/>
        <path className="house-platform" d={`M195 ${lintel}l30-16 37 12-35 16z`}/>
        <path className="house-window" d={`M205 ${lintel+14}l12 6v16l-12-6z`}/>
      </g>}
      {houseCount>7&&<path className="house-trim" d="M240 159l7-3m-7 10 7-3m-7 10 7-3m-7 10 7-3"/>}
    </g>
    {count>1&&<polyline className="memory-house-route" points={route}/>}
    {Array.from({length:count},(_,i)=>i).sort((a,b)=>coordinates(a,count).y-coordinates(b,count).y).map(i=>{
      const {x,y}=coordinates(i,count)
      return <g key={i} transform={`translate(${x} ${y})`} className="memory-stairs-block" data-active={i===active||undefined} data-roof={roof&&i===count-1||undefined}>
        <path className="stairs-depth" d={`M-${tread} 0 0 ${depth} ${tread} 0v${depth}L0 ${depth*2}-${tread} ${depth}z`}/>
        <path className="stairs-side" d={`M0 ${depth} ${tread} 0v${depth}L0 ${depth*2}z`}/>
        <path className="stairs-top" d={`M-${tread} 0 0-${depth} ${tread} 0 0 ${depth}z`}/>
        <path d={`M-${tread*.73} 1 0 ${depth*.72} ${tread*.73} 1`} className="stairs-engraving"/>
        <text x="0" y="4" textAnchor="middle">{String(offset+i+1).padStart(2,'0')}</text>
      </g>
    })}
    {roof&&<g transform={`translate(${roof.x+20} ${roof.y-14})`} className="memory-house-roof-pin">
      <path d="M0-9 7-3 0 6-7-3Z"/><path d="M0-9v15M-7-3H7"/>
    </g>}
  </svg>
}
const pointStyle=(i:number,count:number):CSSProperties=>{
  const p=coordinates(i,count)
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
  const atRoof=Boolean(active&&index===active.records.length-1)
  const nextMonth=active?.key!=='undated'&&groupIndex>0?groups[groupIndex-1]:undefined
  const houseCount=all.find(group=>group.key===active?.key)?.records.length??active?.records.length??0
  const total=useMemo(()=>groups.reduce((sum,group)=>sum+group.records.length,0),[groups])
  const searched=search.trim().length>0
  function walk(delta:number){
    if(!active)return
    const target=index+delta
    if(target>=0&&target<active.records.length){setPosition({month:active.key,index:target});return}
    // A month is its own house. Crossing to another house takes a deliberate click.
  }
  function updateSearch(value:string){setSearch(value);setPosition({month:'',index:0})}

  return <div className="memory-corridor">
    <div className="memory-corridor-tools">
      <div className="memory-corridor-field">
        <IconSearch size={16}/>
        <input ref={searchInput} type="search" aria-label="搜索记忆" placeholder="搜索记忆" value={search} onChange={e=>updateSearch(e.target.value)}/>
        {search&&<button type="button" aria-label="清空搜索" data-icon-action="" onClick={()=>{updateSearch('');searchInput.current?.focus()}}><IconClose size={16}/></button>}
      </div>
      <div className="memory-corridor-field memory-corridor-month" data-soft-select-anchor>
        <IconCalendar size={16}/>
        <SoftSelect ariaLabel="按日期查看记忆" placeholder="按日期" value={active?.key??''} disabled={!active}
          options={groups.map(group=>({value:group.key,label:group.label}))}
          onChange={month=>setPosition({month,index:0})}/>
      </div>
    </div>
    {active&&current?<>
      <p className="memory-stairs-map-label">{active.key==='undated'?'未标日期':active.key}<small>{searched?'搜索 · '+total+' 条':'一阶一段记忆 · 共 '+active.records.length+' 阶'}</small></p>
    <div className="memory-stairs-stage" data-window-date={active.key} data-dense={steps.length>5||undefined}
      tabIndex={0} role="group" aria-label="记忆台阶，使用方向键行走"
      onKeyDown={e=>{
        if(!['ArrowLeft','ArrowRight','ArrowDown','ArrowUp'].includes(e.key))return
        e.preventDefault()
        walk(e.key==='ArrowLeft'||e.key==='ArrowDown'?-1:1)
      }}>
      <Scenery count={steps.length} offset={flight} active={index-flight} total={active.records.length} houseCount={houseCount}/>
      <div className="memory-stairs-traveler" style={pointStyle(index-flight,steps.length)} aria-hidden="true">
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
          data-record-id={record.id} aria-current={selected?'step':undefined} style={pointStyle(i,steps.length)}
          aria-label={(selected?'打开':'走到')+'第 '+(flight+i+1)+' 阶：'+titleOf(record)+(recordDate?'，'+shortDate.format(recordDate):'')}
          onClick={()=>selected?onOpen(record.id):setPosition({month:active.key,index:flight+i})}/>
      })}
    </div>
    <div className="memory-stairs-reading">
      <button type="button" data-icon-action="" aria-label="往回走一阶" disabled={index===0} onClick={()=>walk(-1)}><IconBack size={17}/></button>
      <button className="memory-stairs-detail" type="button" aria-label={'打开记忆：'+titleOf(current)} onClick={()=>onOpen(current.id)}>
        <span aria-live="polite"><strong>{titleOf(current)}</strong><small>{date?<time dateTime={date.toISOString()}>{fullDate.format(date)}</time>:'日期未知'} · {index+1}/{active.records.length} 阶{atRoof?' · 屋顶':''}</small></span>
      </button>
      <button type="button" data-icon-action="" aria-label="往上走一阶" disabled={atRoof} onClick={()=>walk(1)}><IconChevronRight size={17}/></button>
    </div>
    {atRoof&&!searched&&<div className="memory-roof-entry">
      {nextMonth?<button type="button" className="memory-roof-gate" onClick={()=>setPosition({month:nextMonth.key,index:0})}>
        <span className="memory-roof-arch" aria-hidden="true"/>进入 {nextMonth.label}<IconChevronRight size={14}/>
      </button>:<span role="status">已到屋顶</span>}
    </div>}</>:<p className="memory-corridor-empty">{searched?'没有找到相符的记忆。':'还没有留下记忆。'}</p>}
  </div>
}
