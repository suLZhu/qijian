import {useEffect,useState} from 'react'
import {EMOTION_TAGS,type EmotionTag} from './emotionState.mjs'
import {useMemoryRecords,transitionMemoryRecord,changeMemoryTrash,type MemoryLifecycle,type MemoryRecord} from './memoryGovernance'
import {MemoryRecordSheet,MemoryVisualizer} from './memoryViews'
import {MemorySourceDetails} from './MemorySourceDetails'
import {FIXED_MEMORY_CHANGED,fixedDirectoryStatus,type FixedDirectoryStatus} from './fixedMemoryDirectory.mjs'
import {FixedMemoryPanel} from './FixedMemoryPanel'
import {editDreamTrait,type DreamRelation,type ProfileTrait} from './dreamStore.mjs'
import {useDreamSpace} from './useDreamSpace'
import {memoryEvidenceMessage,type MemorySourceConversation} from './memorySource.mjs'
import {isLocalMode} from './apiBase.mjs'
import {chooseDialog,confirmDialog} from './uiDialog'
import './PhoneSpace.css'

const tabs=[['river','记忆长河'],['dream','夜梦回响'],['profile','双端画像'],['stars','记忆星图']] as const
export type MemorySpaceTab=typeof tabs[number][0]
const modeLabel={full:'完整',basic:'基础',offline:'离线'}
const date=(value:string|number)=>Number.isNaN(new Date(value).valueOf())?'时间未知':new Date(value).toLocaleDateString('zh-CN')
const traitGroups={user:'他眼里的你',assistant:'关系成长档案',relationship:'专属相处潜规则'}
const decisions={merge:'已合并',observe:'待观察',link:'已关联'}

export function MemorySpace({person,initialTab,conversations,onDream,canRestore,openSettings}:{
  person:string;initialTab:MemorySpaceTab;conversations:MemorySourceConversation[];onDream:()=>Promise<unknown>;canRestore:()=>boolean;openSettings:()=>void
}){
  const [tab,setTab]=useState(initialTab),[filter,setFilter]=useState<EmotionTag|null>(null),[detail,setDetail]=useState<string|null>(null)
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[notice,setNotice]=useState('')
  const {records,error:recordsError,refresh:refreshRecords}=useMemoryRecords(person)
  const {data,error:dreamError,refresh}=useDreamSpace(person,true)
  const local=isLocalMode()
  const [directory,setDirectory]=useState<FixedDirectoryStatus|null>(null)
  useEffect(()=>{
    if(!local)return
    let active=true
    const update=()=>void fixedDirectoryStatus().then(result=>{if(active)setDirectory(result)}).catch(()=>{})
    update()
    window.addEventListener(FIXED_MEMORY_CHANGED,update)
    return()=>{active=false;window.removeEventListener(FIXED_MEMORY_CHANGED,update)}
  },[local])
  const visible=records.filter(record=>!record.deletedAt)
  const river=visible.filter(record=>!filter||record.emotion?.primaryEmotion===filter||record.emotion?.secondaryEmotion===filter)
    .sort((a,b)=>(Date.parse(b.source?.occurredAt||b.occurredAt||b.createdAt)||0)-(Date.parse(a.source?.occurredAt||a.occurredAt||a.createdAt)||0))
  const latestMode=data?.jobs.find(job=>job.mode)?.mode
  const selected=records.find(record=>record.id===detail)
  const displayStatus=(record:MemoryRecord)=>record.emotion ? record.emotion.primaryEmotion+' · '+record.emotion.emotionIntensity :
    record.activityTier==='archived'||record.lifecycle==='archived'?'沉睡中':record.lifecycle==='candidate'?'待确认':record.lifecycle==='rejected'?'已拒绝':''
  async function transition(record:MemoryRecord,lifecycle:MemoryLifecycle){
    try{await transitionMemoryRecord(record.id,lifecycle,person);await refreshRecords();return true}
    catch{setError('更新记忆失败');return false}
  }
  async function run(){
    if(busy)return
    setBusy(true);setError('');setNotice('')
    try{const result=await onDream();await refresh();await refreshRecords();if(!result)setNotice('暂无新会话可整理，或整理已在运行。')}
    catch{setError('做梦整理未启动，请稍后重试')}
    finally{setBusy(false)}
  }
  async function updateTrait(trait:ProfileTrait,action:'confirm'|'correct'|'delete'|'restore'){
    if(busy)return
    setError('');setBusy(true)
    try{
      let statement:string|undefined
      if((action==='confirm'||action==='correct')&&!trait.evidence.some(ref=>memoryEvidenceMessage(conversations,ref)))throw Error('来源原文不可查看')
      if(action==='delete'&&!await confirmDialog({title:'移入回收站',message:'暂时移除此画像及其召回资格？'}))return
      if(action==='correct'){
        const value=await chooseDialog({title:'纠正画像',message:trait.statement,hideConfirm:true,alternativeLabel:'保存纠正',inputLabel:'修订内容'})
        if(typeof value!=='string')return
        statement=value
      }
      if(!await editDreamTrait(person,{id:trait.id,subject:trait.subject,action,statement}))throw Error('未能保存画像修改')
      await refresh()
    }catch(cause){setError(cause instanceof Error?cause.message:'未能保存画像修改')}
    finally{setBusy(false)}
  }
  function recordDetails(record:MemoryRecord){
    return <>
      <MemorySourceDetails key={record.id} record={record} person={person} conversations={conversations}/>
      {!!record.history?.length&&<details><summary>历史演变（{record.history.length}）</summary>
        {record.history.map((entry,index)=><p key={index}><time>{date(entry.changedAt)}</time> · {entry.state.title} {entry.state.summary}</p>)}
      </details>}
      {local&&!record.deletedAt&&<button type="button" onClick={async()=>{
        if(!await confirmDialog({title:'移入回收站',message:'将这条记忆移出长河？'}))return
        try{await changeMemoryTrash(record,'trash');setDetail(null);await refreshRecords()}catch{setError('无法移入回收站')}
      }}>移入回收站</button>}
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
  const traitRecycle=data?.traits.filter(trait=>trait.deletedAt) || []
  return <div className="phone-space memory-space">
    <div className="memory-space-status">
      <span>{latestMode?modeLabel[latestMode]:local?'待检测':'服务器'} · {visible.length} 条记忆 · {data?.notes[0]?'夜梦 '+new Date(data.notes[0].createdAt).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'暂无夜梦'}</span>
      {local&&<details><summary>{directory?.bound ? directory.path || '目录已绑定' : '未绑定目录'} · 备份</summary><FixedMemoryPanel canRestore={canRestore}/></details>}
      <button type="button" onClick={openSettings}>记忆设置</button>
    </div>
    <div className="memory-space-tabs" aria-label="记忆空间分区">{tabs.map(([id,label])=><button key={id} type="button" aria-pressed={tab===id} onClick={()=>{setTab(id);setDetail(null)}}>{label}</button>)}</div>
    {(error||recordsError||dreamError)&&<p role="alert">{error||recordsError||dreamError}</p>}
    {tab==='river'&&<>
      <div className="memory-emotion-filters" aria-label="按情绪筛选">{[null,...EMOTION_TAGS].map(tag=><button key={tag||'all'} type="button" aria-pressed={tag===filter} onClick={()=>setFilter(tag)}>{tag||'全部'}</button>)}</div>
      {river.length?<ul className="memory-river">{river.map(record=><li key={record.id}><button type="button" onClick={()=>setDetail(record.id)}>
        <span><time>{date(record.source?.occurredAt||record.occurredAt||record.createdAt)}</time><span>{record.summary||record.content||record.title}</span></span><small>{displayStatus(record)}</small>
      </button></li>)}</ul>:<p>暂无符合筛选的记忆。</p>}
    </>}
    {tab==='dream'&&<>
      {local&&<button type="button" disabled={busy} onClick={()=>void run()}>{busy?'整理中…':'立即做梦整理'}</button>}
      {notice&&<p role="status">{notice}</p>}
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
          {trait.status==='candidate'&&<button type="button" disabled={busy} onClick={()=>void updateTrait(trait,'confirm')}>确认</button>}
          {trait.status!=='superseded'&&<button type="button" disabled={busy} onClick={()=>void updateTrait(trait,'correct')}>纠正</button>}
          <button type="button" disabled={busy} onClick={()=>void updateTrait(trait,'delete')}>移入回收站</button>
        </details>)}
      </section>)}
      {!!traitRecycle.length&&<details><summary>画像回收站（{traitRecycle.length}）</summary>{traitRecycle.map(trait=><p key={trait.id}>{trait.statement} <button type="button" disabled={busy} onClick={()=>void updateTrait(trait,'restore')}>恢复</button></p>)}</details>}
    </>}
    {tab==='stars'&&<MemoryVisualizer view="stars" records={visible} onTransition={transition} renderDetails={recordDetails}/>}
    {selected&&<MemoryRecordSheet record={selected} onClose={()=>setDetail(null)} onTransition={transition} renderDetails={recordDetails}/>}
  </div>
}
