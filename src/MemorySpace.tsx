import {useState} from 'react'
import {EMOTION_TAGS,type EmotionTag} from './emotionState.mjs'
import {useMemoryRecords,type MemoryRecord} from './memoryGovernance'
import {MemoryRecordSheet,MemoryVisualizer} from './memoryViews'
import {MemorySourceDetails} from './MemorySourceDetails'
import {type DreamRelation} from './dreamStore.mjs'
import {useDreamSpace} from './useDreamSpace'
import {memoryEvidenceMessage,type MemorySourceConversation} from './memorySource.mjs'
import {isLocalMode} from './apiBase.mjs'
import './PhoneSpace.css'

const tabs=[['river','记忆长河'],['dream','夜梦回响'],['profile','双端画像'],['stars','记忆星图'],['garden','记忆花园'],['diary','记忆日记']] as const
export type MemorySpaceTab=typeof tabs[number][0]
const modeLabel={full:'完整',basic:'基础',offline:'离线'}
const date=(value:string|number)=>Number.isNaN(new Date(value).valueOf())?'时间未知':new Date(value).toLocaleDateString('zh-CN')
const traitGroups={user:'他眼里的你',assistant:'关系成长档案',relationship:'专属相处潜规则'}
const decisions={merge:'已合并',observe:'待观察',link:'已关联'}

export function MemorySpace({person,initialTab,conversations}:{
  person:string;initialTab:MemorySpaceTab;conversations:MemorySourceConversation[];onDream:()=>Promise<unknown>;canRestore:()=>boolean;openSettings:()=>void
}){
  const [tab,setTab]=useState(initialTab),[filter,setFilter]=useState<EmotionTag|null>(null),[detail,setDetail]=useState<string|null>(null)
  const {records,error:recordsError}=useMemoryRecords(person)
  const {data,error:dreamError}=useDreamSpace(person,true)
  const local=isLocalMode()
  const visible=records.filter(record=>!record.deletedAt)
  const river=visible.filter(record=>!filter||record.emotion?.primaryEmotion===filter||record.emotion?.secondaryEmotion===filter)
    .sort((a,b)=>(Date.parse(b.source?.occurredAt||b.occurredAt||b.createdAt)||0)-(Date.parse(a.source?.occurredAt||a.occurredAt||a.createdAt)||0))
  const latestMode=data?.jobs.find(job=>job.mode)?.mode
  const selected=records.find(record=>record.id===detail)
  const displayStatus=(record:MemoryRecord)=>record.emotion ? record.emotion.primaryEmotion+' · '+record.emotion.emotionIntensity :
    record.activityTier==='archived'||record.lifecycle==='archived'?'沉睡中':record.lifecycle==='candidate'?'待确认':record.lifecycle==='rejected'?'已拒绝':''
  function recordDetails(record:MemoryRecord){
    return <>
      <MemorySourceDetails key={record.id} record={record} person={person} conversations={conversations}/>
      {!!record.history?.length&&<details><summary>历史演变（{record.history.length}）</summary>
        {record.history.map((entry,index)=><p key={index}><time>{date(entry.changedAt)}</time> · {entry.state.title} {entry.state.summary}</p>)}
      </details>}

    </>
  }
  function relation(row:DreamRelation){
    return <li key={row.id}><small>{decisions[row.decision as keyof typeof decisions]||'关联'}</small>{[row.targetId,row.sourceId].map(id=>{
      const entry=visible.find(record=>record.id===id)
      return entry?<button key={id} type="button" onClick={()=>setDetail(id)}>{entry.title||entry.summary}</button>:<small key={id}>记忆不可用</small>
    })}{!!row.evidence?.length&&<details><summary>查看原文证据</summary>
      {row.evidence.map(ref=><p key={ref.sessionId+':'+ref.id}>{memoryEvidenceMessage(conversations,ref)?.content||'原文当前不可用'}</p>)}
    </details>}</li>
  }
  return <div className="phone-space memory-space">
    <div className="memory-space-status">
      <span>{latestMode?modeLabel[latestMode]:local?'待检测':'服务器'} · {visible.length} 条记忆 · {data?.notes[0]?'夜梦 '+new Date(data.notes[0].createdAt).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'暂无夜梦'}</span>

    </div>
    <div className="memory-space-tabs" aria-label="记忆空间分区">{tabs.map(([id,label])=><button key={id} type="button" aria-pressed={tab===id} onClick={()=>{setTab(id);setDetail(null)}}>{label}</button>)}</div>
    {(recordsError||dreamError)&&<p role="alert">{recordsError||dreamError}</p>}
    {tab==='river'&&<>
      <div className="memory-emotion-filters" aria-label="按情绪筛选">{[null,...EMOTION_TAGS].map(tag=><button key={tag||'all'} type="button" aria-pressed={tag===filter} onClick={()=>setFilter(tag)}>{tag||'全部'}</button>)}</div>
      {river.length?<ul className="memory-river">{river.map(record=><li key={record.id}><button type="button" onClick={()=>setDetail(record.id)}>
        <span><time>{date(record.source?.occurredAt||record.occurredAt||record.createdAt)}</time><span>{record.summary||record.content||record.title}</span></span><small>{displayStatus(record)}</small>
      </button></li>)}</ul>:<p>暂无符合筛选的记忆。</p>}
    </>}
    {tab==='dream'&&<>
      {!data?.notes.length&&<p>暂无夜梦。</p>}
      {data?.notes.map(note=><article key={note.id} className="memory-letter">
        <time dateTime={new Date(note.createdAt).toISOString()}>{date(note.createdAt)}</time>
        <p>{note.monologue}</p><small>{note.summary}</small>
        {(() => {
          const links=note.relations||data.relations.filter(row=>row.updatedAt===note.createdAt)
          return links.length>0&&<details><summary>查看当次整固与原文</summary><ul>{links.map(relation)}</ul></details>
        })()}
      </article>)}
    </>}
    {tab==='profile'&&<>
      {Object.entries(traitGroups).map(([group,label])=><section key={group} className="memory-profile">
        <h3>{label}</h3>
        {data?.traits.filter(trait=>trait.subject===group&&!trait.deletedAt).map(trait=><details key={trait.id}>
          <summary>{trait.statement} <small>{trait.status==='confirmed'?'已确认':trait.status==='superseded'?'已修订':'待确认'}</small></summary>
          <p>原文证据（{trait.evidenceMessageIds.length}）</p>
          {trait.evidence.map(ref=><p key={ref.sessionId+':'+ref.id}>{memoryEvidenceMessage(conversations,ref)?.content||'原文当前不可用'}</p>)}
        </details>)}
      </section>)}
    </>}
    {(tab==='stars'||tab==='garden'||tab==='diary')&&<MemoryVisualizer view={tab} records={visible} renderDetails={recordDetails}/>}
    {selected&&<MemoryRecordSheet record={selected} onClose={()=>setDetail(null)} renderDetails={recordDetails}/>}
  </div>
}
