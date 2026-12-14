import {useMemo,useRef,useState,type CSSProperties} from 'react'
import {IconClose,IconSearch} from './icons'
import type {MemoryRecord} from './memoryGovernance'
import {corridorRecordDate,groupCorridorMemories} from './memoryCorridor.mjs'
import {SoftSelect} from './SoftSelect'
import scene from './assets/memory-corridor-scene.webp'
import './MemoryCorridor.css'

const CN=['','一','二','三','四','五','六','七','八','九','十','十一','十二']
const cnDay=(d:number)=>d<=10?CN[d]:d<20?'十'+CN[d-10]:d===20?'二十':d<30?'二十'+CN[d-20]:d===30?'三十':'三十一'
const shortDate=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric'})
const titleOf=(record:MemoryRecord)=>record.title||'未命名记忆'
const textOf=(record:MemoryRecord)=>(record.summary||record.content||record.title||'').replace(/^\s*\d{4}年\d{1,2}月\d{1,2}日[，,、：:]?\s*/u,'').replace(/\s+/gu,'').slice(0,44)
// Stair path over the scene art, bottom step to the pavilion door (percent).
const PATH=[[44,86],[52,78],[60,69],[66,60],[61,51],[55,43],[51,36],[57,29],[64,24],[70,19]] as const
function pointAt(t:number){
  const seg=Math.min(PATH.length-2,Math.floor(t*(PATH.length-1)))
  const f=t*(PATH.length-1)-seg
  const [x1,y1]=PATH[seg],[x2,y2]=PATH[seg+1]
  return {left:(x1+(x2-x1)*f)+'%',top:(y1+(y2-y1)*f)+'%'} as CSSProperties
}

export function MemoryCorridor({records,onOpen}:{records:MemoryRecord[];onOpen:(id:string)=>void}){
  const [search,setSearch]=useState('')
  const [searchOpen,setSearchOpen]=useState(false)
  const [snow,setSnow]=useState(()=>localStorage.getItem('ai-home.corridorSnow')!=='off')
  const [position,setPosition]=useState({month:'',index:0})
  const searchInput=useRef<HTMLInputElement>(null)
  const groups=useMemo(()=>groupCorridorMemories(records,search.trim())
    .map(group=>({...group,records:[...group.records].reverse()})),[records,search])
  const groupIndex=Math.max(0,groups.findIndex(group=>group.key===position.month))
  const active=groups[groupIndex]
  const index=active?.key===position.month?Math.min(position.index,active.records.length-1):0
  const current=active?.records[index],date=current?corridorRecordDate(current):null
  const atRoof=Boolean(active&&index===active.records.length-1)
  const nextMonth=active?.key!=='undated'&&groupIndex>0?groups[groupIndex-1]:undefined
  const searched=search.trim().length>0
  const december=active?.key.endsWith('-12')||new Date().getMonth()===11
  const snowing=snow&&december
  const monthTitle=active&&active.key!=='undated'?CN[Number(active.key.slice(5))]+'月纪事':'未标日期'
  function walk(delta:number){
    if(!active)return
    const target=index+delta
    if(target>=0&&target<active.records.length)setPosition({month:active.key,index:target})
  }
  function updateSearch(value:string){setSearch(value);setPosition({month:'',index:0})}

  return <div className="memory-corridor">
    <div className="memory-corridor-search" data-open={searchOpen||undefined}>
      <button type="button" data-icon-action="" aria-label="搜索记忆" aria-expanded={searchOpen}
        onClick={()=>{setSearchOpen(open=>!open);requestAnimationFrame(()=>searchInput.current?.focus())}}>
        <IconSearch size={19}/>
      </button>
      {searchOpen&&<>
        <input ref={searchInput} type="search" aria-label="搜索记忆" value={search}
          onChange={e=>updateSearch(e.target.value)}/>
        {search&&<button type="button" data-icon-action="" aria-label="清空搜索"
          onClick={()=>{updateSearch('');searchInput.current?.focus()}}><IconClose size={16}/></button>}
      </>}
    </div>
    {december&&<button type="button" className="memory-snow-toggle" aria-pressed={snow} aria-label={snow?'关闭下雪':'开启下雪'}
      onClick={()=>{const next=!snow;setSnow(next);localStorage.setItem('ai-home.corridorSnow',next?'on':'off')}}>雪</button>}
    {active&&current?<>
    <div className="memory-corridor-stage" tabIndex={0} role="group" aria-label="记忆台阶，使用方向键行走"
      onKeyDown={e=>{
        if(!['ArrowLeft','ArrowRight','ArrowDown','ArrowUp'].includes(e.key))return
        e.preventDefault();walk(e.key==='ArrowLeft'||e.key==='ArrowDown'?-1:1)
      }}>
      {snowing&&<span className="memory-snow" aria-hidden="true">{Array.from({length:36},(_,i)=><i key={i} style={{left:(i*37%100)+'%',animationDelay:(-(i*1.37%12))+'s',animationDuration:(9+i%5*1.6)+'s',width:2+i%3,height:2+i%3,opacity:.35+(i%4)*.14} as CSSProperties}/>)}</span>}
      <img className="memory-corridor-scene" src={scene} alt="" aria-hidden="true" draggable={false}/>
      {nextMonth&&<span className="memory-pavilion-beam" data-ready={atRoof||undefined} aria-hidden="true"/>}
      {active.records.map((record,i)=>{
        const selected=record.id===current.id
        const recordDate=corridorRecordDate(record)
        const t=active.records.length===1?0:i/(active.records.length-1)
        return <button key={record.id} className="memory-stair-target" type="button"
          data-record-id={record.id} data-active={selected||undefined}
          aria-current={selected?'step':undefined} style={pointAt(t*.92)}
          aria-label={(selected?'打开':'走到')+'第 '+(i+1)+' 阶：'+titleOf(record)+(recordDate?'，'+shortDate.format(recordDate):'')}
          onClick={()=>selected?onOpen(record.id):setPosition({month:active.key,index:i})}/>
      })}
      <span className="memory-corridor-traveler" aria-hidden="true"
        style={pointAt((active.records.length===1?0:index/(active.records.length-1))*.92)}/>
      {nextMonth&&<button type="button" className="memory-pavilion-gate" disabled={!atRoof}
        aria-label={atRoof?'进入'+nextMonth.label:'走到亭子进入'+nextMonth.label}
        onClick={()=>setPosition({month:nextMonth.key,index:0})}/>}
    </div>
    <div className="memory-scroll" aria-live="polite">
      <div className="memory-scroll-paper">
        <div className="memory-scroll-title">
          <strong>{monthTitle}</strong>
          <span className="memory-scroll-month" data-soft-select-anchor>
            <SoftSelect ariaLabel="选择月份与日期" placeholder="选择月份与日期" value={active.key}
              options={groups.map(group=>({value:group.key,label:group.label}))}
              onChange={month=>setPosition({month,index:0})}/>
          </span>
        </div>
        <button type="button" className="memory-scroll-text" aria-label={'打开记忆：'+titleOf(current)}
          onClick={()=>onOpen(current.id)}><span>{textOf(current)}</span></button>
        <div className="memory-scroll-date" aria-hidden="true">
          <span>{date?CN[date.getMonth()+1]+'月'+cnDay(date.getDate())+'日':'日期未知'}</span>
          <i>栖</i>
        </div>
      </div>
    </div>
    </>:<p className="memory-corridor-empty">{searched?'没有找到相符的记忆。':'还没有留下记忆。'}</p>}
  </div>
}
