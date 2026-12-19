import {useEffect,useMemo,useRef,useState} from 'react'
import {useMemoryRecords,type MemoryRecord} from './memoryGovernance'
import {MemorySourceDetails} from './MemorySourceDetails'
import {MemoryCorridor} from './MemoryCorridor'
import type {ProfileTrait} from './dreamStore.mjs'
import {useDreamSpace} from './useDreamSpace'
import {DreamJournal} from './DreamJournal'
import type {MemorySourceConversation} from './memorySource.mjs'
import {pushBackHandler} from './backStack.mjs'
import {IconClose} from './icons'
import './PhoneSpace.css'
import './PhoneMemoryScenes.css'

export type MemorySpaceTab='memory'|'dream'
const dateOf=(record:MemoryRecord)=>record.source?.occurredAt||record.occurredAt||record.createdAt||record.updatedAt
const recordText=(record:MemoryRecord)=>record.summary||record.content||record.title
const isRelated=(trait:ProfileTrait,record:MemoryRecord)=>trait.evidenceMessageIds?.some(id=>record.sourceMessageIds?.includes(id)||id===record.source?.startMessageId||id===record.source?.endMessageId)
function memoryDate(value:string|number){
  const date=new Date(value)
  return Number.isNaN(date.getTime())?null:<time dateTime={date.toISOString()}>{date.toLocaleDateString('zh-CN',{year:'numeric',month:'long',day:'numeric'})}</time>
}
function RecordCard({record,person,conversations,onClose}:{
  record:MemoryRecord;person:string;conversations:MemorySourceConversation[];onClose:()=>void
}){
  const dialog=useRef<HTMLDialogElement>(null)
  const {data}=useDreamSpace(person)
  const traits=(data?.traits??[]).filter(row=>row.subject==='relationship'&&!row.deletedAt&&row.status==='confirmed'&&isRelated(row,record))
    .sort((a,b)=>b.updatedAt-a.updatedAt).slice(0,3)
  useEffect(()=>{
    const el=dialog.current
    if(el&&!el.open)el.showModal()
    return()=>{if(el?.open)el.close()}
  },[])
  useEffect(()=>pushBackHandler(()=>{onClose();return true}),[onClose])
  return <dialog ref={dialog} className="phone-memory-record"
    aria-label={record.title||'记忆卡片'} onCancel={event=>{event.preventDefault();onClose()}}
    onClick={event=>{if(event.target===event.currentTarget)onClose()}}>
    <article>
      <header><span>{memoryDate(dateOf(record))}{record.emotion&&<small>{record.emotion.primaryEmotion}</small>}</span>
        <button data-icon-action="" type="button" aria-label="关闭记忆卡片" onClick={onClose}><IconClose size={16}/></button></header>
      <h3>{record.title}</h3>
      <p>{recordText(record)}</p>
      {record.source?.coreQuote&&<blockquote>{record.source.coreQuote}</blockquote>}
      {traits.length>0&&<div className="phone-memory-fragments">
        <h4>相处片段</h4>{traits.map(trait=><p key={trait.id}>{trait.statement}</p>)}
      </div>}
      <MemorySourceDetails record={record} person={person} conversations={conversations}/>
    </article>
  </dialog>
}
function CorridorSpace({person,conversations,sceneImage}:{person:string;conversations:MemorySourceConversation[];sceneImage?:string}){
  const {records,error}=useMemoryRecords(person)
  const [detail,setDetail]=useState<string|null>(null)
  const visible=useMemo(()=>records.filter(row=>!row.deletedAt&&
    !('nonFactual' in row&&row.nonFactual===true)&&!('supersededBy' in row&&row.supersededBy)&&
    (row.lifecycle==='active'||row.lifecycle==='archived')),[records])
  const selected=visible.find(row=>row.id===detail)
  return <div className="phone-space memory-space phone-memory-space">
    <section data-memory-scene="corridor" aria-label="记忆台阶">
      {error?<p role="alert">暂时读不到这片记忆。</p>:<MemoryCorridor records={visible} onOpen={setDetail} sceneImage={sceneImage}/>}
    </section>
    {selected&&<RecordCard key={selected.id} record={selected} person={person} conversations={conversations}
      onClose={()=>setDetail(null)}/>}
  </div>
}
function DreamSpace({person,illustrated,radio}:{person:string;illustrated:boolean;radio:boolean}){
  const {data,error}=useDreamSpace(person,true)
  return <div className="phone-space memory-space phone-memory-space" data-dream-reader={true}>
    <section data-memory-scene="dream" aria-label="夜梦回响">
      {error&&<p role="alert">暂时读不到夜梦。</p>}
      <DreamJournal key={person} notes={data?.notes??[]} illustrated={illustrated} radio={radio}/>
    </section>
  </div>
}
export function MemorySpace({person,initialTab,conversations,illustratedDream=false,radioDream=false,memorySceneImage}:{
  person:string;initialTab:MemorySpaceTab;conversations:MemorySourceConversation[];illustratedDream?:boolean;radioDream?:boolean;memorySceneImage?:string
}){
  return initialTab==='dream'?<DreamSpace key={person} person={person} illustrated={illustratedDream} radio={radioDream}/>
    :<CorridorSpace key={person} person={person} conversations={conversations} sceneImage={memorySceneImage}/>
}
