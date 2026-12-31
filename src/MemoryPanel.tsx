import { useEffect, useRef, useState, type ReactNode } from 'react'
import {useFailureNotice,recordFailure} from './useFailureNotice'
import './MemoryPanel.css'
import {QjChevron} from './icons'
import { isLocalMode, apiFetch } from './apiBase.mjs'
import { confirmDialog } from './uiDialog'
import { ExpandableTextarea } from './ExpandableTextarea'
import { DreamPanel } from './DreamPanel'
import { MaskedInput } from './MaskedInput'
import { readVectorConfig, writeVectorConfig } from './vectorRecall.mjs'
import {
  unresolvedOp, addNote, cleanupRecord, restoreRecord, archiveRecord, correctRecord,
  migrateLegacyToCore, parseLatentHarvest, memoryTextMatches, countLatentLanded,
} from './memoryCore.mjs'
import {
  readCoreState, saveCoreState,
  migrateLegacyMemoryOnce, coreCorruptNotice, resetCorruptCore, CORE_EVENT, coreKey,
} from './memoryCoreStore.mjs'
import { propagateDestroy } from './destroyPropagation.mjs'
import { warmupLocalMemory } from './memoryDatabase.mjs'
import { announceMcpBindingChange } from './useMcpSettings'

// 记忆面板（新管线唯一源）：core 记录/候选/未解决/便条/线索/回收站、
// 旧记忆手动迁移、Latent 一次性导入、消息历史向量、夜梦。
// 自动整理已停：助手自己判断记录（8 个记忆工具），不再后台烧量整理。
const STATE_LABEL: Record<string,string> = {current:'当前',archived:'已归档',superseded:'已被取代',retracted:'已撤回',trashed:'回收站'}

// 展开时才挂载正文，避免初次把数百条记忆/夜梦历史全部渲染。
function MemoryFold({title,count,initial=false,children}:{title:string;count?:number;initial?:boolean;children:()=>ReactNode}){
  const [open,setOpen]=useState(initial)
  return <details className="memory-config-fold" open={open} onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary><span className="qj-disclosure-label">{title}</span>{count!==undefined&&<small>{count} 条</small>}<QjChevron/></summary>
    {open&&<div className="memory-fold-body">{children()}</div>}
  </details>
}
// Presentation only: group current authoritative records by local calendar.
function memoryDate(row:any){
  const date=new Date(row.createdAtMs||row.createdAt||NaN)
  return Number.isFinite(date.getTime())?{year:String(date.getFullYear()),month:String(date.getMonth()+1).padStart(2,'0'),day:date.getDate(),time:date.getTime()}:null
}
function MemoryPage({rows,render}:{rows:any[];render:(row:any)=>ReactNode}){
  const [page,setPage]=useState(0),size=8,last=Math.max(0,Math.ceil(rows.length/size)-1),at=Math.min(page,last)
  return <><ul className="memory-record-list">{rows.slice(at*size,at*size+size).map(render)}</ul>
    {last>0&&<div className="memory-page memory-record-tools"><button type="button" disabled={at===0} onClick={()=>setPage(at-1)}>上一页</button><small>{at+1} / {last+1}</small><button type="button" disabled={at===last} onClick={()=>setPage(at+1)}>下一页</button></div>}
  </>
}
function MemoryTimeline({rows,searching,render}:{rows:any[];searching:boolean;render:(row:any)=>ReactNode}){
  const [overrides,setOverrides]=useState<Record<string,boolean>>({})
  const years=new Map<string,Map<string,any[]>>()
  for(const row of [...rows].sort((a,b)=>(memoryDate(b)?.time||0)-(memoryDate(a)?.time||0))){
    const date=memoryDate(row),year=date?.year||'未知',month=date?.month||'未知'
    if(!years.has(year))years.set(year,new Map())
    const months=years.get(year)!
    if(!months.has(month))months.set(month,[])
    months.get(month)!.push(row)
  }
  function fold(key:string,label:string,count:number,initial:boolean,kind:'year'|'month',content:()=>ReactNode){
    const open=overrides[key]??initial
    return <section key={key} className={'memory-time-group memory-time-'+kind}>
      <button type="button" className="memory-time-toggle" aria-expanded={open} onClick={()=>setOverrides(old=>({...old,[key]:!open}))}>
        <span className="qj-disclosure-label">{label}</span><small>{count} 条</small><QjChevron open={open}/>
      </button>
      {open&&content()}
    </section>
  }
  return <div className="memory-time-list" aria-label="按年月浏览记忆">
    {[...years.entries()].map(([year,months],i)=>fold(year,year==='未知'?'时间未标注':year+'年',[...months.values()].reduce((n,r)=>n+r.length,0),searching&&rows.length<=100||i===0,'year',()=>[...months.entries()].map(([month,list],j)=>fold(year+'-'+month,month==='未知'?'日期未标注':Number(month)+'月',list.length,searching&&rows.length<=100||i===0&&j===0,'month',()=> <MemoryPage rows={list} render={render}/>))))}
  </div>
}
function MemoryRecordRow({r,children}:{r:any;children:()=>ReactNode}){
  const [expanded,setExpanded]=useState(false),date=memoryDate(r),title=String(r.summary||r.text||'记忆').replace(/\s+/g,' ')
  return <li className="memory-record-row"><details className="memory-record-details" onToggle={e=>setExpanded(e.currentTarget.open)}>
    <summary className="memory-record-summary">
      <span className="memory-record-date">{date?Number(date.month)+'月'+date.day+'日':'未标注'}</span>
      <span className="memory-record-summary-heading"><b className="memory-record-summary-text">{title}</b></span>
      <QjChevron open={expanded} className="memory-record-caret"/>
    </summary>
    {expanded&&<div className="memory-record-expanded">{children()}</div>}
  </details></li>
}
const MIGRATION_LABEL:Record<string,string>={records:'导入记录',archived:'已归档',candidate:'旧候选已转入',superseded:'已取代',retracted:'已撤回',rejected:'已拒绝',unresolved:'未解决事项',threads:'线索',notes:'便条',relations:'关系资料',tombstones:'销毁记录',skippedDestroyed:'跳过已销毁',skippedDuplicate:'跳过重复',latent:'Latent 导入',conflicts:'冲突',at:'迁移时间'}
const readable=(value:any):string=>typeof value==='string'?value:typeof value==='number'?String(value):typeof value==='boolean'?(value?'是':'否'):Array.isArray(value)?value.map(readable).filter(Boolean).join('、'):value&&typeof value==='object'?Object.values(value).map(readable).filter(Boolean).join(' · '):''
export function MemoryPanel({person,assistants,onJumpToSource,onDream}:{
  person:string
  assistants:{id:string;name:string}[]
  onJumpToSource?:(conversationId:string,messageId?:string)=>void
  onDream?:()=>Promise<unknown>
}) {
  const [state,setState]=useState<any>(()=>readCoreState(person))
  const [query,setQuery]=useState('')
  const [tab,setTab]=useState<'records'|'maintenance'>('records')
  const [note,setNote]=useState('')
  const [openText,setOpenText]=useState('')
  const [notice,setNotice]=useState('')
  const [error,setError]=useFailureNotice('记忆')
  const [busy,setBusy]=useState('')
  const [latentConn,setLatentConn]=useState<any>(null)
  const [vector,setVector]=useState(()=>readVectorConfig(person))
  const fileRef=useRef<HTMLInputElement>(null)
  const local=isLocalMode()
  const corrupt=coreCorruptNotice(person)

  useEffect(()=>{
    const refresh=()=>{setState(readCoreState(person))}
    const changed=(event:Event)=>{const key=(event as CustomEvent).detail;if(key===coreKey(person))refresh()}
    refresh();setVector(readVectorConfig(person))
    window.addEventListener(CORE_EVENT,changed)
    window.addEventListener('storage',refresh)
    return()=>{window.removeEventListener(CORE_EVENT,changed);window.removeEventListener('storage',refresh)}
  },[person])
  useEffect(()=>{
    if(!local)return
    let alive=true
    void apiFetch('/api/mcp',{credentials:'include'}).then(r=>r.json()).then(data=>{
      if(!alive)return
      const rows=data?.connections||data?.items||[]
      setLatentConn(rows.find((row:any)=>row.provider==='latent')||null)
    }).catch(()=>{})
    return ()=>{alive=false}
  },[local])

  const fail=(e:unknown)=>setError(e instanceof Error?e.message:String(e))
  const updState=(change:(current:any)=>any)=>{ try{ const next=saveCoreState(person,change(readCoreState(person))); setState(next); return next }catch(e){ fail(e); setState(readCoreState(person)); return null } }

  const records=state.records.filter((r:any)=>!query.trim()||memoryTextMatches(query,[r.text,r.summary,r.currentState].filter(Boolean).join(' ')))
  const byState=(name:string)=>records.filter((r:any)=>r.state===name)

  const destroyRecord=async(id:string)=>{
    const record=state.records.find((x:any)=>x.id===id)
    if(!record)return
    if(!await confirmDialog({title:'永久销毁',message:'永久销毁这条记忆？销毁后永不复活，旧备份恢复也不会带回；另一位记忆、消息向量与梦记里的相关内容一并清理。',danger:true,confirmLabel:'永久销毁'}))return
    setError(''); setNotice('')
    try{
      const current=readCoreState(person).records.find((r:any)=>r.id===id)
      if(JSON.stringify(current)!==JSON.stringify(record))throw Error('待销毁记忆已变化，请重新确认')
      const propagated=await propagateDestroy(person,current,{people:assistants.map(a=>a.id)})
      setState(readCoreState(person))
      if(propagated.failures.length)fail(new Error('记忆已销毁，但传播清理部分失败：'+propagated.failures.join('；')))
      else setNotice('已永久销毁，全部副本与向量/梦记相关内容已清理。')
    }catch(e){ fail(e); setState(readCoreState(person)) }
  }

  const runMigration=async()=>{
    setBusy('migrate'); setError(''); setNotice('')
    try{
      const result=await migrateLegacyMemoryOnce(assistants.map(a=>a.id),{openDb:()=>warmupLocalMemory()})
      setState(readCoreState(person))
      setNotice(result.migrated?'本次记忆已完整回读校验；只清理已核验的旧源。'+(result.idbError||result.problems?.length||result.retained?'仍有旧数据保留待处理。':''):result.problems?.length?recordFailure('旧记忆存在未能解析的内容，原文仍保留。','记忆'):'没有待迁移的旧记忆（已迁移过）。')
    }catch(e){ fail(e) } finally{ setBusy('') }
  }
  const runCleanup=()=>{
    const next=updState(current=>current)
    if(next)setNotice('已整理归档，未按条数删除记忆：当前 '+next.records.filter((r:any)=>r.state==='current').length+' 条，回收站 '+next.records.filter((r:any)=>r.state==='trashed').length+' 条。')
  }

  // Latent 一次性导入：harvest 是拼凑检索，可能不全，任何
  // complete 判据都只是提示、永不自动删连接。导入落 core 回读
  // 校验后，一律经用户二次确认才删连接；不完整/0条/缺人同样
  // 不删，取消确认保留连接可重试。
  const importLatent=async()=>{
    if(!latentConn||busy)return
    setBusy('latent'); setError(''); setNotice('')
    try{
      const response=await apiFetch('/api/memory/latent-import',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:'{}'})
      const data=await response.json().catch(()=>({}))
      if(!response.ok)throw new Error(data.error||'Latent 导入失败，连接未删除，可重试')
      // people 以连接存量为准：返回谁导谁（含已移除助手），不按前端名册过滤
      const returnedPeople=Object.keys(data.people||{})
      if(!returnedPeople.length)throw new Error('Latent 没有返回任何人的内容，导入 0 条，连接未删除')
      const reports:any[]=[]
      let totalImported=0
      for(const personId of returnedPeople){
        const raw=data.people[personId]
        const parsed={records:parseLatentHarvest(raw.results||raw)}
        const before=readCoreState(personId)
        const migrated=migrateLegacyToCore({latentRecords:parsed.records,existing:before})
        const saved=saveCoreState(personId,migrated.state)
        // saveCoreState 已经完整回读校验；沿用实际验证后的内容计算落地数。
        const landed=countLatentLanded(parsed.records,saved)
        totalImported+=landed
        reports.push({person:personId,imported:landed,parsed:parsed.records.length,conflicts:migrated.conflicts||[]})
      }
      if(!totalImported)throw new Error('Latent 本次导入 0 条有效内容，连接未删除，可重试或放弃内容删除连接')
      const missing=assistants.map(a=>a.id).filter(id=>!returnedPeople.includes(id))
      const zeroPeople=reports.filter(r=>!r.imported).map(r=>r.person)
      const reasons:string[]=[...(data.incompleteReasons||[])]
      if(missing.length)reasons.push('连接里没有这些助手的 token，未导入：'+missing.join('、'))
      if(zeroPeople.length)reasons.push('这些人本次导入 0 条：'+zeroPeople.join('、'))
      const complete=data.complete===true&&!missing.length&&!zeroPeople.length
      setState(readCoreState(person))
      // complete 只作提示：拼凑检索可能不全，判据自报完整也
      // 不自动删连接，一律二次确认。
      const confirmed=await confirmDialog({
        title:complete?'导入完成，确认删除连接？':'导入不完整，确认删除连接？',
        message:'已导入 '+totalImported+' 条并落盘。Latent 是拼凑检索，可能不全，完整性判据只作提示、不能证明云端全量已取回'
          +(complete?'（本次判据提示可能完整）。':'：'+reasons.join('；')+'。')
          +'删除连接后未取回部分将无法再取。确认删除连接吗？取消则保留连接，可稍后重试导入。',
        danger:true,confirmLabel:'确认删除连接',cancelLabel:'保留连接'})
      if(!confirmed){
        setNotice('Latent 已导入 '+totalImported+' 条，连接已保留（未经确认，未删除）。')
        return
      }
      const del=await apiFetch('/api/mcp/'+encodeURIComponent(latentConn.id),{method:'DELETE',credentials:'include',headers:{'Content-Type':'application/json'},body:'{}'})
      if(!del.ok)throw new Error('内容已导入，但删除 Latent 连接失败，请到 MCP 页手动移除')
      setLatentConn(null); announceMcpBindingChange()
      setState(readCoreState(person))
      setNotice('Latent 已导入 '+totalImported+' 条，经确认删除连接'+(complete?'（判据提示可能完整，但拼凑检索可能不全）。':'（已确认放弃未取回部分）。'))
    }catch(e){ fail(e) } finally{ setBusy('') }
  }
  const abandonLatent=async()=>{
    if(!latentConn||busy)return
    if(!await confirmDialog({title:'放弃 Latent 内容',message:'不导入，直接删除 Latent 连接？云端全部内容将无法再取回。确认放弃吗？',danger:true,confirmLabel:'放弃并删除'}))return
    setBusy('latent'); setError('')
    try{
      const del=await apiFetch('/api/mcp/'+encodeURIComponent(latentConn.id),{method:'DELETE',credentials:'include',headers:{'Content-Type':'application/json'},body:'{}'})
      if(!del.ok)throw new Error('删除 Latent 连接失败')
      setLatentConn(null); announceMcpBindingChange()
      setNotice('Latent 连接已删除。')
    }catch(e){ fail(e) } finally{ setBusy('') }
  }
  const importFile=async(file:File)=>{
    setBusy('file'); setError(''); setNotice('')
    try{
      const parsed={records:parseLatentHarvest(JSON.parse(await file.text()))}
      if(!parsed.records.length)throw new Error('文件里没有可导入的记忆记录')
      const migrated=migrateLegacyToCore({latentRecords:parsed.records,existing:readCoreState(person)})
      const saved=saveCoreState(person,migrated.state)
      setState(readCoreState(person))
      setNotice('文件导入完成：实际落库 '+countLatentLanded(parsed.records,saved)+'/'+parsed.records.length+' 条，冲突 '+(migrated.conflicts||[]).length+' 项')
    }catch(e){ fail(e) } finally{ setBusy('') }
  }

  return <div className="memory-panel memory-core-panel">
    <nav className="qj-settings-tabs memory-tabs" role="tablist" aria-label="记忆管理分类">
      {([['records','记忆记录'],['maintenance','配置与维护']] as const).map(([id,title])=><button key={id} type="button" role="tab" aria-selected={tab===id} className={tab===id?'active':''} onClick={()=>setTab(id)}>{title}</button>)}
    </nav>
    {corrupt&&<p role="alert">记忆数据损坏，原文已保留，普通写入已拒绝覆盖：{corrupt}
      <button type="button" onClick={async()=>{
        if(!await confirmDialog({title:'放弃损坏原文重建',message:'损坏原文会保留在诊断备份里，但当前记忆库将从空重建。确认放弃吗？建议先从备份恢复。',danger:true,confirmLabel:'放弃并重建'}))return
        try{ resetCorruptCore(person); setState(readCoreState(person)); setNotice('已放弃损坏原文并重建空记忆库，原文保留在诊断备份。') }catch(e){ fail(e) }
      }}>放弃损坏原文重建</button></p>}
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert">{error}</p>}


    {tab==='records'&&<><section aria-label="记忆记录" className="memory-content">
      <div className="memory-record-search"><input type="search" aria-label="搜索记忆" value={query} onChange={e=>setQuery(e.target.value)} placeholder="搜索标题、内容或关键词"/><button type="button" disabled={!query} onClick={()=>setQuery('')}>清空筛选</button></div>
      {['current','archived','superseded','retracted','trashed'].map(name=>
        <MemoryFold key={name+query} title={STATE_LABEL[name]} count={byState(name).length} initial={name==='current' || !!query.trim()&&byState(name).length>0}>
          {()=> <><MemoryTimeline rows={byState(name)} searching={!!query.trim()} render={(r:any)=><MemoryRecordRow key={r.id} r={r}>{()=> <>
            <p className="memory-record-content">{r.text}</p>{r.level==='L3'&&<small>私密记忆</small>}
            {r.currentState&&<p className="memory-record-content">{readable(r.currentState)}</p>}
            {r.anchor?.quote&&<details className="memory-long"><summary>原话片段</summary><blockquote>{r.anchor.quote}</blockquote></details>}
            {r.chain?.length>0&&<details><summary>变迁链</summary>{r.chain.map((c:any,i:number)=><p key={i}>{readable(c.text||c.currentState||c)}</p>)}</details>}
            <div className="memory-actions">
            {(r.anchor?.conversationId||r.anchor?.sessionId)&&onJumpToSource&&<button type="button" onClick={()=>onJumpToSource(r.anchor.conversationId||r.anchor.sessionId,r.anchor.messageId)}>跳回原话</button>}
            {name==='current'&&<><button type="button" onClick={()=>updState(current=>archiveRecord(current,r.id).state)}>归档</button><button type="button" onClick={async()=>{if(await confirmDialog({title:'撤回记忆',message:'撤回后不再作为当前事实使用，原记录保留作历史。',confirmLabel:'撤回'}))updState(current=>correctRecord(current,r.id,{reason:'用户撤回'}).state)}}>撤回</button></>}
            {name==='archived'&&<button type="button" onClick={()=>updState(current=>archiveRecord(current,r.id,{restore:true}).state)}>恢复当前</button>}
            {['current','archived'].includes(name)&&<button type="button" onClick={()=>updState(current=>cleanupRecord(current,r.id,{}).state)}>进回收站</button>}
            {['retracted','superseded'].includes(name)&&<button className="memory-danger" type="button" onClick={()=>void destroyRecord(r.id)}>永久销毁</button>}
            {name==='trashed'&&<><button type="button" onClick={()=>updState(current=>restoreRecord(current,r.id).state)}>恢复</button><button className="memory-danger" type="button" onClick={()=>void destroyRecord(r.id)}>永久销毁</button></>}
            </div></>}</MemoryRecordRow>}/>{!byState(name).length&&<p className="memory-hint">暂无记录。</p>}</>}
        </MemoryFold>)}
      {!records.length&&<p>还没有记忆记录。</p>}
    </section>

    <MemoryFold title="未解决清单">{()=> <>
      {state.unresolved.filter((u:any)=>u.status==='open').map((u:any)=><p key={u.id}>{u.text}
        <button type="button" onClick={()=>updState(current=>unresolvedOp(current,{action:'close',id:u.id}).state)}>划掉</button></p>)}
      {!state.unresolved.some((u:any)=>u.status==='open')&&<p>没有悬着的事。</p>}
      <input value={openText} onChange={e=>setOpenText(e.target.value)} placeholder="记一件没完的事"/>
      <button type="button" onClick={()=>{if(openText.trim()){if(updState(current=>unresolvedOp(current,{action:'add',text:openText}).state))setOpenText('')}}}>记下</button>
    </>}</MemoryFold>

    <MemoryFold title="留便条">{()=> <>
      <ExpandableTextarea value={note} onChange={e=>setNote(e.target.value)} placeholder="记错了？写便条，他判断改不改并回话"/>
      <button type="button" onClick={()=>{if(note.trim()){if(updState(current=>addNote(current,{text:note}).state))setNote('')}}}>留便条</button>
      {state.notes.slice(-10).map((n:any)=><p key={n.id}>{n.text}{n.reply?` —— ${n.reply}`:'（未回）'}</p>)}
    </>}</MemoryFold>

    {state.threads.length>0&&<MemoryFold title="线索" count={state.threads.length}>{()=> <>
      {state.threads.slice(-10).map((t:any)=><p key={t.id}>{t.text}</p>)}
    </>}</MemoryFold>}

    </>}

    {tab==='maintenance'&&<section className="memory-content" aria-label="维护">
    <MemoryFold title="迁移与清理">{()=> <>

      {state.migrationReport&&<details><summary>迁移报告</summary><dl className="memory-report">{Object.entries(state.migrationReport).filter(([key])=>MIGRATION_LABEL[key]).map(([key,value])=><div key={key}><dt>{MIGRATION_LABEL[key]}</dt><dd>{readable(value)}</dd></div>)}</dl></details>}
      <button type="button" disabled={!!busy} onClick={()=>void runMigration()}>手动迁移旧记忆</button>
      <button type="button" onClick={runCleanup}>按上限归档清理</button>
      <input ref={fileRef} type="file" accept=".json,application/json" hidden aria-label="导入记忆文件"
        onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void importFile(f)}}/>
      <button type="button" disabled={!!busy} onClick={()=>fileRef.current?.click()}>从文件导入记忆（JSON）</button>
    </>}</MemoryFold>

    {latentConn&&<MemoryFold title="Latent 一次性导入">{()=> <>
      <p>云端旧记忆可能无法全部取回，确认前不会删除连接。</p>
      <button type="button" disabled={!!busy} onClick={()=>void importLatent()}>{busy==='latent'?'导入中…':'一次性导入'}</button>
      <button className="memory-danger" type="button" disabled={!!busy} onClick={()=>void abandonLatent()}>放弃内容并删除连接</button>
    </>}</MemoryFold>}

    <MemoryFold title="消息历史向量（可选）">{()=> <>
      <p>开启后历史检索文本会发往向量服务，敏感文本除外。</p>
      <label><input type="checkbox" checked={vector.enabled}
        onChange={e=>{const next={...vector,enabled:e.target.checked};setVector(next);writeVectorConfig(person,next)}}/>开启</label>
      <label><input type="checkbox" checked={vector.rerank}
        onChange={e=>{const next={...vector,rerank:e.target.checked};setVector(next);writeVectorConfig(person,next)}}/>重排</label>
      <label>单独 Key（可空，复用硅基流动供应商）
        <MaskedInput value={vector.apiKey} onChange={e=>setVector({...vector,apiKey:e.target.value})}
          onBlur={()=>writeVectorConfig(person,vector)}/></label>
      <label>端点（可空）
        <input value={vector.endpoint} onChange={e=>setVector({...vector,endpoint:e.target.value})}
          onBlur={()=>writeVectorConfig(person,vector)}/></label>
      <label>嵌入模型（修改会重建索引）
        <input value={vector.embedModel||''} placeholder="BAAI/bge-m3" onChange={e=>setVector({...vector,embedModel:e.target.value})}
          onBlur={()=>writeVectorConfig(person,vector)}/></label>
      <label>重排模型
        <input value={vector.rerankModel||''} placeholder="BAAI/bge-reranker-v2-m3" onChange={e=>setVector({...vector,rerankModel:e.target.value})}
          onBlur={()=>writeVectorConfig(person,vector)}/></label>
    </>}</MemoryFold>

    {local&&<MemoryFold title="夜梦回响">{()=> <DreamPanel key={person} person={person} onRun={onDream}/>}</MemoryFold>}
    </section>}
  </div>
}
