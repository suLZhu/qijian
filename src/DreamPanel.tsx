import { useEffect, useRef, useState } from 'react'
import { editDreamTrait, readDreamDashboard, type DreamDashboard, type ProfileTrait } from './dreamStore.mjs'
import { DREAM_UPDATED } from './dreamRunner.mjs'
import type { MemorySourceConversation } from './memorySource.mjs'
import {readLocalAuto,writeLocalAuto} from './memoryLocalOrganize.mjs'
import { chooseDialog, confirmDialog } from './uiDialog'
import {TimeSelect} from './TimeSelect'
import {QjChevron} from './icons'

const modeLabel = {full:'完整模式',basic:'基础模式',offline:'未完成',local:'旧本机夜记','night-dream':'夜梦回响'}
const subjects = {user:'用户动态画像',assistant:'助手关系成长',relationship:'相处潜规则'}
const status = {candidate:'待确认',confirmed:'已确认',superseded:'已修订'}
const jobs = {queued:'未完成',running:'运行中',success:'已完成'}

export function DreamPanel({person,conversations=[],onRun,diagnostic=false}:{
  person:string;conversations?:MemorySourceConversation[];onRun?:()=>Promise<unknown>;diagnostic?:boolean
}) {
  const [data,setData]=useState<DreamDashboard|null>(null)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [schedule,setSchedule]=useState(()=>readLocalAuto(person))
  const [scheduleSaved,setScheduleSaved]=useState(false)
  const pendingTrait=useRef(new Set<string>())
  useEffect(()=>{
    let alive=true
    setSchedule(readLocalAuto(person));setScheduleSaved(false)
    const refresh=()=>void readDreamDashboard(person).then(value=>{if(alive)setData(value)}).catch(()=>{
      if(alive)setError('读取记忆整理状态失败')
    })
    const changed=(event:Event)=>{if((event as CustomEvent).detail===person)refresh()}
    window.addEventListener(DREAM_UPDATED,changed)
    refresh()
    return ()=>{alive=false; window.removeEventListener(DREAM_UPDATED,changed)}
  },[person])
  async function run(){
    if(!onRun || busy)return
    setBusy(true)
    setError('')
    try {
      const result=await onRun()
      setData(await readDreamDashboard(person))
      if (!result) setError('本周期已处理、任务正在运行，或暂无可整理会话。')
    } catch (cause) {setError(cause instanceof Error ? cause.message : '无法启动整理，请稍后重试。')}
    finally {setBusy(false)}
  }
  async function update(trait:ProfileTrait,action:'confirm'|'correct'|'delete') {
    let statement: string | undefined
    if (action !== 'delete' && !trait.evidence.some(ref=>conversations.some(session=>session.id===ref.sessionId && session.messages.some(message=>message.id===ref.id)))) {
      setError('来源原文不可查看，此条目无法确认或纠正。')
      return
    }
    const key=JSON.stringify([person,trait.subject,trait.id])
    if(pendingTrait.current.has(key))return
    pendingTrait.current.add(key)
    try {
      if (action === 'delete' && !await confirmDialog({title:'删除画像条目',message:'从画像中移除此项及其召回资格？',danger:true,confirmLabel:'删除'})) return
      if (action === 'correct') {
        const value = await chooseDialog({title:'纠正画像条目',message:trait.statement,inputLabel:'输入修订内容',inputMode:'text',confirmLabel:'保存纠正'})
        if (typeof value !== 'string') return
        statement=value
      }
      if (!await editDreamTrait(person,{id:trait.id,subject:trait.subject,action,statement})) throw new Error()
      setData(await readDreamDashboard(person))
    } catch {setError('条目修改未保存，请检查内容与证据。')}
    finally{pendingTrait.current.delete(key)}
  }
  const latest=data?.jobs[0]
  const latestMode=data?.jobs.find(job=>job.mode)?.mode
  return <section className="memory-panel-section">
    <h4>{diagnostic ? '做梦任务' : '夜梦回响 · 做梦'}</h4>
    <p role="status">{latestMode ? modeLabel[latestMode] : '等待检测运行模式'}{latest && ' · '+jobs[latest.status]}</p>
    {latest?.reason && <p>{latest.reason}</p>}
    {error && <p role="alert">{error}</p>}
    {!diagnostic&&onRun&&<form className="memory-dream-schedule" aria-label="做梦时间" onSubmit={event=>{
      event.preventDefault()
      writeLocalAuto({dreamEnabled:schedule.dreamEnabled,dreamTime:schedule.dreamTime},person)
      const persisted=readLocalAuto(person)
      if(persisted.dreamEnabled!==schedule.dreamEnabled||persisted.dreamTime!==schedule.dreamTime){setError('未能保存该助手的夜记时间。');return}
      setSchedule(persisted);setScheduleSaved(true);setError('')
    }}>
      <label className="qj-switch-row"><span className="qj-switch-row-label">每晚定时做梦</span><input type="checkbox" className="ui-switch" checked={schedule.dreamEnabled}
        onChange={event=>{setSchedule({...schedule,dreamEnabled:event.target.checked});setScheduleSaved(false)}}/></label>
      <div className="qj-field-row"><span className="qj-field-row-label">每天做梦时间</span><TimeSelect label="做梦时间" value={schedule.dreamTime}
        onChange={dreamTime=>{setSchedule({...schedule,dreamTime});setScheduleSaved(false)}}/></div>
      <button type="submit">保存做梦时间</button>
      <small>每晚到点各做一篇梦，像日记记在夜梦回响；用这位助手自己的模型与人格，素材取白天对话与记忆。梦是虚构，不进记忆检索、不提炼成事实，旧梦保留。当天到点且栖间在运行时执行，失败会重试。</small>
      {scheduleSaved&&<small role="status">做梦时间已保存。</small>}
    </form>}
    {onRun && <button type="button" disabled={busy} onClick={()=>void run()}>{busy ? '做梦中…' : '立即做一个梦'}</button>}
    {latest?.counts && <p>合并 {latest.counts.merged} · 归档 {latest.counts.archived||0} · 关联 {latest.counts.linked} · 摘要 {latest.summaryCount||0}</p>}
    {!!data?.relations.length && <details><summary><span className="qj-disclosure-label">事实关联</span><QjChevron/></summary><ul>{data.relations.map(row=><li key={row.id}>
      {({merge:'已合并',observe:'疑似同一事件',link:'已关联'})[row.decision as 'merge'|'observe'|'link']} · 证据 {row.evidenceMessageIds.join('、')}
    </li>)}</ul></details>}
    {!diagnostic && data && <>
      <details><summary><span className="qj-disclosure-label">私密梦境回顾</span><small>{data.notes.length} 篇</small><QjChevron/></summary>
        {data.notes.map(note=><article key={note.id}><small>{new Date(note.createdAt).toLocaleString('zh-CN')} · {note.kind==='local-sketch'?'旧本机夜记':note.kind==='night-dream'?'夜梦回响':'梦境'}</small><p>{note.monologue}</p><p>{note.summary}</p></article>)}
      </details>
      {Object.entries(subjects).map(([subject,title])=><details key={subject}><summary><span className="qj-disclosure-label">{title}</span><QjChevron/></summary>
        {data.traits.filter(trait=>trait.subject===subject).map(trait=><article key={trait.id}>
          <p>{trait.statement} · {status[trait.status]}</p>
          <details><summary><span className="qj-disclosure-label">来源证据</span><small>{trait.evidenceMessageIds.length} 条</small><QjChevron/></summary>
            {trait.evidence.map(ref=>{
              const session=conversations.find(item=>item.id===ref.sessionId)
              const message=session?.messages.find(item=>item.id===ref.id)
              return <p key={ref.id}>{ref.role==='user' ? '用户' : '助手'} · {message?.content || '原文当前不可用'}</p>
            })}
          </details>
          {trait.status==='candidate' && <button type="button" onClick={()=>void update(trait,'confirm')}>确认</button>}
          {trait.status!=='superseded' && <button type="button" onClick={()=>void update(trait,'correct')}>纠正</button>}
          <button type="button" onClick={()=>void update(trait,'delete')}>删除</button>
        </article>)}
      </details>)}
    </>}
  </section>
}
