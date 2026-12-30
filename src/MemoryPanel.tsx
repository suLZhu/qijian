import { useEffect, useRef, useState } from 'react'
import {useFailureNotice,recordFailure} from './useFailureNotice'
import './MemoryPanel.css'
import { isLocalMode, apiFetch } from './apiBase.mjs'
import { confirmDialog } from './uiDialog'
import { ExpandableTextarea } from './ExpandableTextarea'
import { DreamPanel } from './DreamPanel'
import { MaskedInput } from './MaskedInput'
import { readVectorConfig, writeVectorConfig } from './vectorRecall.mjs'
import {
  setIdentityField, banCallName, revertIdentityField, decideProposal,
  unresolvedOp, addNote, cleanupRecord, restoreRecord, fingerprint,
  migrateLegacyToCore, parseLatentHarvest, memoryTextMatches, countLatentLanded,
} from './memoryCore.mjs'
import {
  readIdentityCard, saveIdentityCard, readCoreState, saveCoreState,
  migrateLegacyMemoryOnce, coreCorruptNotice, resetCorruptCore,
} from './memoryCoreStore.mjs'
import { propagateDestroy } from './destroyPropagation.mjs'
import { warmupLocalMemory } from './memoryDatabase.mjs'
import { announceMcpBindingChange } from './useMcpSettings'

// 记忆面板（新管线唯一源）：core 记录/候选/未解决/便条/线索/回收站、
// 身份卡、旧记忆手动迁移、Latent 一次性导入、消息历史向量、夜梦。
// 自动整理已停：助手自己判断记录（8 个记忆工具），不再后台烧量整理。
const FIELDS: [string,string][] = [['callName','称呼'],['name','名字'],['pronoun','代词'],['identity','身份'],['relationship','关系'],['preferences','偏好与忌讳'],['principles','相处原则'],['notes','其他']]
const STATE_LABEL: Record<string,string> = {current:'当前',candidate:'待确认',archived:'已归档',superseded:'已被取代',retracted:'已撤回',trashed:'回收站'}

export function MemoryPanel({person,assistants,onJumpToSource,onDream}:{
  person:string
  assistants:{id:string;name:string}[]
  onJumpToSource?:(conversationId:string,messageId?:string)=>void
  onDream?:()=>Promise<unknown>
}) {
  const [card,setCard]=useState<any>(()=>readIdentityCard())
  const [state,setState]=useState<any>(()=>readCoreState(person))
  const [query,setQuery]=useState('')
  const [note,setNote]=useState('')
  const [openText,setOpenText]=useState('')
  const [banText,setBanText]=useState('')
  const [notice,setNotice]=useState('')
  const [error,setError]=useFailureNotice('记忆')
  const [busy,setBusy]=useState('')
  const [latentConn,setLatentConn]=useState<any>(null)
  const [vector,setVector]=useState(()=>readVectorConfig(person))
  const fileRef=useRef<HTMLInputElement>(null)
  const local=isLocalMode()
  const corrupt=coreCorruptNotice(person)

  useEffect(()=>{ setState(readCoreState(person)); setCard(readIdentityCard()); setVector(readVectorConfig(person)) },[person])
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
  const updCard=(c:any)=>{ try{ setCard(c); saveIdentityCard(c) }catch(e){ fail(e); setCard(readIdentityCard()) } }
  const updState=(s:any)=>{ try{ const next=saveCoreState(person,s); setState(next); return next }catch(e){ fail(e); setState(readCoreState(person)); return null } }

  const records=state.records.filter((r:any)=>!query.trim()||memoryTextMatches(query,[r.text,r.summary,r.currentState].filter(Boolean).join(' ')))
  const byState=(name:string)=>records.filter((r:any)=>r.state===name)

  const confirmCandidate=(id:string)=>{
    const next=JSON.parse(JSON.stringify(state))
    const row=next.records.find((r:any)=>r.id===id)
    if(row){ row.state='current'; row.updatedAtMs=Date.now(); next.rejected=(next.rejected||[]).filter((fp:string)=>fp!==fingerprint(row.text)) }
    updState(next)
  }
  const rejectCandidate=(id:string)=>{
    const next=JSON.parse(JSON.stringify(state))
    const row=next.records.find((r:any)=>r.id===id)
    if(row){
      next.rejected=[...new Set([...(next.rejected||[]),fingerprint(row.text)])]
      next.records=next.records.filter((r:any)=>r.id!==id)
    }
    updState(next)
  }
  const destroyRecord=async(id:string)=>{
    const record=state.records.find((x:any)=>x.id===id)
    if(!record)return
    if(!await confirmDialog({title:'永久销毁',message:'永久销毁这条记忆？销毁后永不复活，旧备份恢复也不会带回；另一位记忆、消息向量与梦记里的相关内容一并清理。',danger:true,confirmLabel:'永久销毁'}))return
    setError(''); setNotice('')
    try{
      const propagated=await propagateDestroy(person,record,{people:assistants.map(a=>a.id)})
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
      setNotice(result.migrated?'本次记忆已完整回读校验；只清理已核验的旧源。'+(result.idbError||result.problems?.length||result.retained?'仍有旧数据保留待处理。':'')+'报告：'+JSON.stringify(result.reports):result.problems?.length?recordFailure('旧记忆存在未能解析的内容，原文仍保留。','记忆'):'没有待迁移的旧记忆（已迁移过）。')
    }catch(e){ fail(e) } finally{ setBusy('') }
  }
  const runCleanup=()=>{
    const next=updState(state)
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
        setNotice('Latent 已导入 '+totalImported+' 条，连接已保留（未经确认，未删除）。'+JSON.stringify(reports))
        return
      }
      const del=await apiFetch('/api/mcp/'+encodeURIComponent(latentConn.id),{method:'DELETE',credentials:'include',headers:{'Content-Type':'application/json'},body:'{}'})
      if(!del.ok)throw new Error('内容已导入，但删除 Latent 连接失败，请到 MCP 页手动移除')
      setLatentConn(null); announceMcpBindingChange()
      setState(readCoreState(person))
      setNotice('Latent 已导入 '+totalImported+' 条，经确认删除连接'+(complete?'（判据提示可能完整，但拼凑检索可能不全）。':'（已确认放弃未取回部分）。')+JSON.stringify(reports))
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
      setNotice('文件导入完成：实际落库 '+countLatentLanded(parsed.records,saved)+'/'+parsed.records.length+' 条，冲突 '+JSON.stringify(migrated.conflicts||[]))
    }catch(e){ fail(e) } finally{ setBusy('') }
  }

  return <div className="memory-panel">
    <p>记忆由助手自己判断记录（8 个记忆工具），没有后台自动整理。浮现够格才递、否则留空；私聊群聊相通，L3 不进群聊。</p>
    {corrupt&&<p role="alert">记忆数据损坏，原文已保留，普通写入已拒绝覆盖：{corrupt}
      <button type="button" onClick={async()=>{
        if(!await confirmDialog({title:'放弃损坏原文重建',message:'损坏原文会保留在诊断备份里，但当前记忆库将从空重建。确认放弃吗？建议先从备份恢复。',danger:true,confirmLabel:'放弃并重建'}))return
        try{ resetCorruptCore(person); setState(readCoreState(person)); setNotice('已放弃损坏原文并重建空记忆库，原文保留在诊断备份。') }catch(e){ fail(e) }
      }}>放弃损坏原文重建</button></p>}
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert">{error}</p>}
    {state.migrationReport&&<details><summary>迁移报告</summary><pre>{JSON.stringify(state.migrationReport,null,2)}</pre></details>}

    <section aria-label="身份卡"><h3>身份卡（唯一源，可改可回滚）</h3>
      {FIELDS.map(([f,label])=><label key={f}>{label}
        <input defaultValue={card.fields[f]} key={f+card.fields[f]}
          onBlur={e=>{if(e.target.value!==card.fields[f])updCard(setIdentityField(card,f,e.target.value).card)}}/>
      </label>)}
      <p>禁用称呼：{card.bannedCallNames.length?card.bannedCallNames.join('、'):'无'}
        <input value={banText} onChange={e=>setBanText(e.target.value)} placeholder="加一个禁用称呼"/>
        <button type="button" onClick={()=>{if(banText.trim()){updCard(banCallName(card,banText.trim()).card);setBanText('')}}}>禁用</button>
      </p>
      <button type="button" onClick={()=>updCard(revertIdentityField(card,'callName').card)}>称呼回滚到上一个</button>
      {card.migrationConflicts?.length>0&&<details open><summary>身份迁移冲突（请确认）</summary>
        {card.migrationConflicts.map((c:any,i:number)=><p key={i}>{c.field}：{JSON.stringify(c.values||c)}</p>)}
      </details>}
      {card.proposals.filter((p:any)=>p.status==='pending').map((p:any)=><p key={p.id}>{assistants.find(a=>a.id===p.by)?.name||'助手'}提议把{FIELDS.find(([f])=>f===p.field)?.[1]||p.field}改为「{p.value}」（确认前仍用现值）
        <button type="button" onClick={()=>updCard(decideProposal(card,p.id,true).card)}>确认</button>
        <button type="button" onClick={()=>updCard(decideProposal(card,p.id,false).card)}>不用</button></p>)}
    </section>

    <section aria-label="记忆记录"><h3>记忆记录</h3>
      <input value={query} onChange={e=>setQuery(e.target.value)} placeholder="搜索记忆"/>
      {['candidate','current','archived','superseded','retracted'].map(name=>byState(name).length>0&&
        <div key={name}><h4>{STATE_LABEL[name]}（{byState(name).length}）</h4>
          {byState(name).slice(0,100).map((r:any)=><article key={r.id}>
            <p>{r.text}{r.level==='L3'?'（L3 私密）':''}</p>
            {r.currentState&&<p>当下：{r.currentState}</p>}
            {r.anchor?.quote&&<blockquote>{r.anchor.quote}</blockquote>}
            {r.chain?.length>0&&<details><summary>变迁链</summary>{r.chain.map((c:any,i:number)=><p key={i}>{c.text||c.currentState||JSON.stringify(c)}</p>)}</details>}
            {name==='candidate'&&<><button type="button" onClick={()=>confirmCandidate(r.id)}>确认记下</button>
              <button type="button" onClick={()=>rejectCandidate(r.id)}>不用记</button></>}
            {(r.anchor?.conversationId||r.anchor?.sessionId)&&onJumpToSource&&<button type="button" onClick={()=>onJumpToSource(r.anchor.conversationId||r.anchor.sessionId,r.anchor.messageId)}>跳回原话</button>}
            {name!=='trashed'&&<button type="button" onClick={()=>updState(cleanupRecord(state,r.id,{}).state)}>进回收站</button>}
          </article>)}
        </div>)}
      {!records.length&&<p>还没有记忆记录。</p>}
    </section>

    <section aria-label="未解决清单"><h3>未解决清单</h3>
      {state.unresolved.filter((u:any)=>u.status==='open').map((u:any)=><p key={u.id}>{u.text}
        <button type="button" onClick={()=>updState(unresolvedOp(state,{action:'close',id:u.id}).state)}>划掉</button></p>)}
      {!state.unresolved.some((u:any)=>u.status==='open')&&<p>没有悬着的事。</p>}
      <input value={openText} onChange={e=>setOpenText(e.target.value)} placeholder="记一件没完的事"/>
      <button type="button" onClick={()=>{if(openText.trim()){updState(unresolvedOp(state,{action:'add',text:openText}).state);setOpenText('')}}}>记下</button>
    </section>

    <section aria-label="留便条"><h3>留便条</h3>
      <ExpandableTextarea value={note} onChange={e=>setNote(e.target.value)} placeholder="记错了？写便条，他判断改不改并回话"/>
      <button type="button" onClick={()=>{if(note.trim()){updState(addNote(state,{text:note}).state);setNote('')}}}>留便条</button>
      {state.notes.slice(-10).map((n:any)=><p key={n.id}>{n.text}{n.reply?` —— ${n.reply}`:'（未回）'}</p>)}
    </section>

    {state.threads.length>0&&<section aria-label="线索"><h3>线索</h3>
      {state.threads.slice(-10).map((t:any)=><p key={t.id}>{t.text}</p>)}
    </section>}

    <section aria-label="回收站"><h3>回收站</h3>
      {byState('trashed').map((r:any)=><p key={r.id}>{r.text}
        <button type="button" onClick={()=>updState(restoreRecord(state,r.id).state)}>恢复</button>
        <button type="button" onClick={()=>void destroyRecord(r.id)}>永久销毁</button></p>)}
      {!byState('trashed').length&&<p>回收站是空的。</p>}
    </section>

    <section aria-label="迁移与清理"><h3>迁移与清理</h3>
      <button type="button" disabled={!!busy} onClick={()=>void runMigration()}>手动迁移旧记忆</button>
      <button type="button" onClick={runCleanup}>按上限归档清理</button>
      <input ref={fileRef} type="file" accept=".json,application/json" hidden aria-label="导入记忆文件"
        onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void importFile(f)}}/>
      <button type="button" disabled={!!busy} onClick={()=>fileRef.current?.click()}>从文件导入记忆（JSON）</button>
    </section>

    {latentConn&&<section aria-label="Latent 一次性导入"><h3>Latent 一次性导入</h3>
      <p>检测到旧 Latent 连接。内容在云端、本机零副本：先一次性导入进新记忆库；拼凑检索可能不全，完整性判据只作提示，导入后一律经你二次确认才删连接、永不自动删除，失败/0条不删连接可重试。</p>
      <button type="button" disabled={!!busy} onClick={()=>void importLatent()}>{busy==='latent'?'导入中…':'一次性导入'}</button>
      <button type="button" disabled={!!busy} onClick={()=>void abandonLatent()}>放弃内容并删除连接</button>
    </section>}

    <section aria-label="消息历史向量"><h3>消息历史向量（可选）</h3>
      <p>只辅助历史原文检索，不沾记忆浮现。开启后查询与消息文本会外发到向量服务；敏感文本不外发。</p>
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
      <label>嵌入模型（可空，默认 BAAI/bge-m3；换兼容端点时填那家的模型名，改了会重建向量）
        <input value={vector.embedModel||''} placeholder="BAAI/bge-m3" onChange={e=>setVector({...vector,embedModel:e.target.value})}
          onBlur={()=>writeVectorConfig(person,vector)}/></label>
      <label>重排模型（可空，默认 BAAI/bge-reranker-v2-m3）
        <input value={vector.rerankModel||''} placeholder="BAAI/bge-reranker-v2-m3" onChange={e=>setVector({...vector,rerankModel:e.target.value})}
          onBlur={()=>writeVectorConfig(person,vector)}/></label>
    </section>

    {local&&<section aria-label="夜梦回响"><h3>夜梦回响</h3>
      <DreamPanel key={person} person={person} onRun={onDream}/>
    </section>}
  </div>
}
