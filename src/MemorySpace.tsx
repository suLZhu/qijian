import {useEffect,useMemo,useRef,useState,type CSSProperties,type ReactNode} from 'react'
import {EMOTION_TAGS,type EmotionState,type EmotionTag} from './emotionState.mjs'
import {useMemoryRecords,type MemoryRecord} from './memoryGovernance'
import {MemorySourceDetails} from './MemorySourceDetails'
import type {DreamNote,ProfileTrait} from './dreamStore.mjs'
import {useDreamSpace} from './useDreamSpace'
import type {MemorySourceConversation} from './memorySource.mjs'
import {pushBackHandler} from './backStack.mjs'
import {starLayout} from './memoryVisuals.mjs'
import {IconBack,IconBook,IconChevronRight,IconClose,IconFlower,IconStar} from './icons'
import './PhoneSpace.css'
import './PhoneMemoryScenes.css'

const SCENES=[
  {id:'stars',label:'记忆星空',Icon:IconStar},
  {id:'garden',label:'记忆花园',Icon:IconFlower},
  {id:'dream',label:'夜梦回响',Icon:IconBook},
  {id:'diary',label:'记忆日记',Icon:IconBook},
] as const
type Scene=typeof SCENES[number]['id']
export type MemorySpaceTab=Scene|'river'|'profile'
const sceneLabel=(scene:Scene)=>SCENES.find(row=>row.id===scene)!.label
const validScene=(initial:MemorySpaceTab)=>initial==='river'||initial==='profile'?null:initial
const dateOf=(record:MemoryRecord)=>record.source?.occurredAt||record.occurredAt||record.createdAt||record.updatedAt
const dateLabel=(value:string|number)=>{
  const date=new Date(value)
  return Number.isNaN(date.getTime())?'':date.toLocaleDateString('zh-CN',{year:'numeric',month:'long',day:'numeric'})
}
const datetime=(value:string|number)=>{
  const date=new Date(value)
  return Number.isNaN(date.getTime())?undefined:date.toISOString()
}
const tierOf=(record:MemoryRecord)=>record.activityTier??record.tier
const recordText=(record:MemoryRecord)=>record.summary||record.content||record.title
const chrono=(a:MemoryRecord,b:MemoryRecord)=>String(dateOf(b)).localeCompare(String(dateOf(a)))
const isRelated=(trait:ProfileTrait,record:MemoryRecord)=>trait.evidenceMessageIds?.some(id=>record.sourceMessageIds?.includes(id)||id===record.source?.startMessageId||id===record.source?.endMessageId)
const emotionTones:Record<EmotionTag,string>={
  悸动:'accent',渴慕:'danger',撩拨:'warning',沉溺:'accent',偏爱:'ok',妒意:'danger',
  委屈:'muted',嗔怒:'danger',戏谑:'warning',雀跃:'warning',思念:'accent',平淡:'muted',
}
const toneOf=(emotion?:EmotionTag)=>emotion?emotionTones[emotion]:'muted'
function memoryDate(value:string|number){return <time dateTime={datetime(value)}>{dateLabel(value)}</time>}

function SceneIllustration({scene}:{scene:Scene}){
  // The same CSS illustration doubles as an illustrated silence on empty scenes.
  return <span className="phone-memory-art" data-art={scene} aria-hidden="true">
    <i/><i/><i/><i/>
  </span>
}
function EmptyScene({scene}:{scene:Scene}){
  return <div className="phone-memory-scene-empty" role="img"
    aria-label={scene==='dream'?'一张没有字的夜梦信笺':scene==='diary'?'一本打开的空白日记':scene==='garden'?'安静的空花圃':'一片安静的夜空'}>
    <SceneIllustration scene={scene}/>
  </div>
}
function ScenePager({index,total,onChange,label}:{index:number;total:number;onChange:(page:number)=>void;label:string}){
  const navigation=useRef<HTMLElement>(null)
  function turn(page:number){
    onChange(page)
    navigation.current?.closest('.qj-main')?.scrollTo({top:0})
  }
  const previous=()=>turn(index-1),next=()=>turn(index+1)
  return total>1?<nav ref={navigation} className="phone-memory-pager" aria-label={label}
    onKeyDown={event=>{
      if(event.key==='ArrowLeft'&&index>0){event.preventDefault();previous()}
      if(event.key==='ArrowRight'&&index+1<total){event.preventDefault();next()}
    }}>
    <button type="button" aria-label="上一页" disabled={index===0} onClick={previous}><IconBack size={16}/></button>
    <span aria-live="polite">{index+1} / {total}</span>
    <button type="button" aria-label="下一页" disabled={index+1===total} onClick={next}><IconChevronRight size={16}/></button>
  </nav>:null
}
function RecordCard({record,person,conversations,traits,onClose}:{
  record:MemoryRecord;person:string;conversations:MemorySourceConversation[];traits:ProfileTrait[];onClose:()=>void
}){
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
      <header><span>{memoryDate(dateOf(record))}{record.emotion&&<small>{record.emotion.primaryEmotion}</small>}</span>
        <button type="button" aria-label="关闭记忆卡片" onClick={onClose}><IconClose size={16}/></button></header>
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
function Sky({records,onOpen}:{records:MemoryRecord[];onOpen:(id:string)=>void}){
  const points=useMemo(()=>starLayout(records,{max:30}),[records])
  const [page,setPage]=useState(0)
  const pages=Math.ceil(records.length/30),index=Math.min(page,Math.max(0,pages-1))
  const later=useMemo(()=>index===0?points:starLayout(records.slice(index*30,(index+1)*30),{max:30}),[records,index,points])
  return <>
    <div className="phone-memory-sky">
      {!later.length?<EmptyScene scene="stars"/>:later.map(({record,left,top},position)=>{
        const emotion=record.emotion, strength=emotion?.emotionIntensity??1
        const dimension=emotion?Math.max(0,EMOTION_TAGS.indexOf(emotion.primaryEmotion)):0
        const aim={
          '--scene-x':left+'%','--scene-y':top+'%',
          '--star-size':(9+Math.min(5,Math.max(1,strength))*3+dimension%3)+'px',
          '--star-light':String(.35+Math.min(5,Math.max(1,strength))*.13),
          '--star-rhythm':(2.8+dimension*.16)+'s',
          '--scene-delay':-(position%9)*.4+'s',
        } as CSSProperties
        return <button type="button" className="phone-memory-star" key={record.id}
          aria-label={'记忆星：'+record.title+(emotion?'，'+emotion.primaryEmotion:'')} title={record.title}
          data-emotion={emotion?.primaryEmotion} data-tone={toneOf(emotion?.primaryEmotion)}
          style={aim} onClick={()=>onOpen(record.id)}><i aria-hidden="true"/></button>
      })}
    </div>
    <ScenePager index={index} total={pages} label="星空翻页" onChange={setPage}/>
  </>
}
function growthOf(record:MemoryRecord,traits:ProfileTrait[]){
  if(tierOf(record)==='archived'||record.lifecycle==='archived')return 'seed'
  if(tierOf(record)==='pinned'||traits.some(trait=>trait.subject==='relationship'&&isRelated(trait,record)))return 'bloom'
  const growth=(record.recallCount||0)+(record.wakeCount||0)+(record.history?.length||0)
  return growth>=4?'bloom':growth?'sprout':'bud'
}
const growthName={seed:'休眠',bud:'花苞',sprout:'新叶',bloom:'盛开'}
function Garden({records,traits,onOpen}:{records:MemoryRecord[];traits:ProfileTrait[];onOpen:(id:string)=>void}){
  const [page,setPage]=useState(0)
  const pages=Math.ceil(records.length/12),index=Math.min(page,Math.max(0,pages-1))
  return <>
    <div className="phone-memory-garden">
      {!records.length?<EmptyScene scene="garden"/>:<div className="phone-memory-plants">
        {records.slice(index*12,(index+1)*12).map(record=>{
          const growth=growthOf(record,traits)
          return <button type="button" className="phone-memory-plant" key={record.id} data-growth={growth}
            data-tone={toneOf(record.emotion?.primaryEmotion)} title={record.title}
            aria-label={'记忆花：'+record.title+'，'+growthName[growth]} onClick={()=>onOpen(record.id)}>
            <i/><i/><i/><b/>
          </button>
        })}
      </div>}
    </div>
    <ScenePager index={index} total={pages} label="花园翻页" onChange={setPage}/>
  </>
}
function dreamEmotion(note:DreamNote,records:MemoryRecord[]):EmotionTag|undefined{
  // Prefer explicit saved emotion, then the strongest emotion in a linked
  // source memory; don't fabricate emotion using present-day assistant state.
  const metadata=note as DreamNote&{emotion?:EmotionTag|EmotionState}
  const tag=typeof metadata.emotion==='string'?metadata.emotion:metadata.emotion?.primaryEmotion
  if(tag&&EMOTION_TAGS.includes(tag))return tag
  const sources=new Set(note.relations?.flatMap(row=>[row.sourceId,row.targetId]))
  return records.filter(row=>sources.has(row.id)&&row.emotion)
    .sort((a,b)=>(b.emotion?.emotionIntensity??0)-(a.emotion?.emotionIntensity??0))[0]?.emotion?.primaryEmotion
}
function DreamJournal({notes,records}:{notes:DreamNote[];records:MemoryRecord[]}){
  const [page,setPage]=useState(0)
  const [expanded,setExpanded]=useState(false)
  const index=Math.min(page,Math.max(0,notes.length-1)),note=notes[index]
  if(!note)return <div className="phone-memory-paper"><EmptyScene scene="dream"/></div>
  const emotion=dreamEmotion(note,records)
  return <>
    <article className="phone-memory-paper phone-memory-dream-page" data-tone={toneOf(emotion)} key={note.id}>
      <SceneIllustration scene="dream"/>
      <header><span>{memoryDate(note.createdAt)}</span><small>{emotion?emotion+' · ':''}梦境</small></header>
      <p>{note.summary||note.monologue}</p>
      {note.monologue&&note.summary&&note.monologue.trim()!==note.summary.trim()&&<>
        <button type="button" className="phone-memory-expand" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded?'收起信笺':'展开信笺'}</button>
        {expanded&&<div className="phone-memory-letter-text">{note.monologue}</div>}
      </>}
      <small className="phone-memory-dream-mark">梦中想象，非真实记忆</small>
    </article>
    <ScenePager index={index} total={notes.length} label="夜梦日记翻页" onChange={next=>{setPage(next);setExpanded(false)}}/>
  </>
}
function Diary({records,traits,onOpen}:{records:MemoryRecord[];traits:ProfileTrait[];onOpen:(id:string)=>void}){
  const [page,setPage]=useState(0)
  const impressions=useMemo(()=>['user','assistant'].map(subject=>traits.find(row=>row.subject===subject)),[traits])
  const important=useMemo(()=>records.filter(record=>record.lifecycle==='active').sort((a,b)=>{
    const priority=(record:MemoryRecord)=>(tierOf(record)==='pinned'?100:0)+(record.emotion?.emotionIntensity??0)+(record.recallCount||0)
    return priority(b)-priority(a)||chrono(a,b)
  }),[records])
  const pairAvailable=impressions.some(Boolean)
  const total=important.length+Number(pairAvailable),index=Math.min(page,Math.max(0,total-1)),record=important[index]
  if(!total)return <div className="phone-memory-paper"><EmptyScene scene="diary"/></div>
  return <>
    <article className="phone-memory-paper phone-memory-diary-page" key={record?.id??'impressions'}>
      <SceneIllustration scene="diary"/>
      {record?<><header>{memoryDate(dateOf(record))}{record.emotion&&<small>{record.emotion.primaryEmotion}</small>}</header>
        <h3>{record.title}</h3><p>{recordText(record)}</p>
        <button type="button" className="phone-memory-expand" onClick={()=>onOpen(record.id)}>打开记忆</button>
      </>:<>
        <h3>双端印象</h3>
        <div className="phone-memory-impressions">
          {impressions.map((trait,slot)=>trait?<section key={trait.id}><h4>{slot===0?'关于你':'关于助手'}</h4>
            <p>{trait.statement}</p>{memoryDate(trait.updatedAt)}
          </section>:<span key={slot} className="phone-memory-impression-blank" aria-hidden="true"/>)}
        </div>
      </>}
    </article>
    <ScenePager index={index} total={total} label="记忆日记翻页" onChange={setPage}/>
  </>
}
export function MemorySpace({person,initialTab,conversations}:{
  person:string;initialTab:MemorySpaceTab;conversations:MemorySourceConversation[]
}){
  const directScene=validScene(initialTab)
  const [scene,setScene]=useState<Scene|null>(directScene),[detail,setDetail]=useState<string|null>(null)
  const space=useRef<HTMLDivElement>(null),lastScene=useRef<Scene|null>(scene)
  const {records,error:recordsError}=useMemoryRecords(person)
  const {data,error:dreamError}=useDreamSpace(person,true)
  const visible=useMemo(()=>records.filter(row=>!row.deletedAt&&
    !('nonFactual' in row&&row.nonFactual===true)&&!('supersededBy' in row&&row.supersededBy)&&
    (row.lifecycle==='active'||row.lifecycle==='archived')).sort(chrono),[records])
  const traits=useMemo(()=>(data?.traits??[]).filter(row=>!row.deletedAt&&row.status==='confirmed').sort((a,b)=>b.updatedAt-a.updatedAt),[data])
  const selected=visible.find(row=>row.id===detail)
  useEffect(()=>scene&&!directScene?pushBackHandler(()=>{setScene(null);return true}):undefined,[scene,directScene])
  useEffect(()=>{
    const previous=lastScene.current
    lastScene.current=scene
    if(previous===scene)return
    const root=space.current
    root?.closest('.qj-main')?.scrollTo({top:0})
    const focus=scene?root?.querySelector<HTMLElement>('.phone-memory-scene-head h2'):
      previous?root?.querySelector<HTMLElement>('.phone-memory-entry[data-scene="'+previous+'"]'):null
    focus?.focus({preventScroll:true})
  },[scene])
  const panels:Record<Scene,ReactNode>={
    stars:<Sky records={visible} onOpen={setDetail}/>,
    garden:<Garden records={visible} traits={traits} onOpen={setDetail}/>,
    dream:<DreamJournal notes={data?.notes??[]} records={visible}/>,
    diary:<Diary records={visible} traits={traits} onOpen={setDetail}/>,
  }
  return <div ref={space} className="phone-space memory-space phone-memory-space">
    {!scene?<div className="phone-memory-entrance" aria-label="记忆空间场景">
      {SCENES.filter(({id})=>id!=='dream').map(({id,label,Icon})=><button type="button" className="phone-memory-entry" data-scene={id} key={id} onClick={()=>setScene(id)}>
        <SceneIllustration scene={id}/><span><Icon size={14}/>{label}</span>
      </button>)}
    </div>:<section data-memory-scene={scene} aria-label={sceneLabel(scene)}>
      <header className="phone-memory-scene-head">
        {!directScene&&<button type="button" className="phone-memory-back" aria-label="返回记忆场景" onClick={()=>setScene(null)}><IconBack size={16}/></button>}
        <h2 tabIndex={-1}>{sceneLabel(scene)}</h2>
      </header>
      {((scene==='dream'&&dreamError)||(scene!=='dream'&&recordsError))&&<p role="alert">暂时读不到{scene==='dream'?'夜梦':'这片记忆'}。</p>}
      {panels[scene]}
    </section>}
    {selected&&<RecordCard record={selected} person={person} conversations={conversations}
      traits={traits.filter(trait=>trait.subject==='relationship'&&isRelated(trait,selected)).slice(0,3)}
      onClose={()=>setDetail(null)}/>}
  </div>
}
