import {useEffect,useMemo,useRef,useState} from 'react'
import {MemoryCorridor,type MemoryRecord} from './MemoryCorridor'
import {useDreamSpace} from './useDreamSpace'
import {DreamJournal} from './DreamJournal'
import {readCoreState} from './memoryCoreStore.mjs'
import {pushBackHandler} from './backStack.mjs'
import {IconClose} from './icons'
import './PhoneSpace.css'
import './PhoneMemoryScenes.css'

export type MemorySpaceTab='memory'|'dream'
function memoryDate(value:string|number|undefined){
  if(value===undefined)return null
  const date=new Date(value)
  return Number.isNaN(date.getTime())?null:<time dateTime={date.toISOString()}>{date.toLocaleDateString('zh-CN',{year:'numeric',month:'long',day:'numeric'})}</time>
}
function RecordCard({record,onClose}:{record:MemoryRecord;onClose:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null)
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
      <header><span>{memoryDate(record.anchor?.at||record.createdAt)}</span>
        <button data-icon-action="" type="button" aria-label="关闭记忆卡片" onClick={onClose}><IconClose size={16}/></button></header>
      <h3>{record.title}</h3>
      <p>{record.content}</p>
      {record.currentState&&<p>当下：{record.currentState}</p>}
      {record.anchor?.quote&&<blockquote>{record.anchor.quote}</blockquote>}
    </article>
  </dialog>
}
function CorridorSpace({person,sceneImage}:{person:string;sceneImage?:string}){
  const [detail,setDetail]=useState<string|null>(null)
  const visible=useMemo<MemoryRecord[]>(()=>{
    try{
      return readCoreState(person).records
        .filter((r:any)=>['current','archived'].includes(r.state))
        .map((r:any)=>({id:r.id,title:(r.summary||r.text||'').slice(0,40),summary:r.summary,content:r.text,createdAt:r.createdAt,anchor:r.anchor,state:r.state,level:r.level,currentState:r.currentState}))
    }catch{return[]}
  },[person])
  const selected=visible.find(row=>row.id===detail)
  return <div className="phone-space memory-space phone-memory-space">
    <section data-memory-scene="corridor" aria-label="记忆台阶">
      <MemoryCorridor records={visible} onOpen={setDetail} sceneImage={sceneImage}/>
    </section>
    {selected&&<RecordCard key={selected.id} record={selected} onClose={()=>setDetail(null)}/>}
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
export function MemorySpace({person,initialTab,illustratedDream=false,radioDream=false,memorySceneImage}:{
  person:string;initialTab:MemorySpaceTab;conversations?:unknown[];illustratedDream?:boolean;radioDream?:boolean;memorySceneImage?:string
}){
  return initialTab==='dream'?<DreamSpace key={person} person={person} illustrated={illustratedDream} radio={radioDream}/>
    :<CorridorSpace key={person} person={person} sceneImage={memorySceneImage}/>
}
