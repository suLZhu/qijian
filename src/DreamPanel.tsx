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
const jobs = {queued:'未完成',running:'运行中',success:'已完成',failed:'失败'}

export function DreamPanel({person,conversations=[],onRun,onProfile,diagnostic=false,section='all'}:{
  person:string;conversations?:MemorySourceConversation[];onRun?:()=>Promise<unknown>;
  onProfile?:()=>Promise<{status:string;traits?:number;reason?:string;slotFallback?:boolean}|null>;diagnostic?:boolean;
  /** 画像生成独立于夜梦：'dream' 只梦、'traits' 只画像、'all' 诊断页全显。 */
  section?:'all'|'dream'|'traits'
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
  const [profileBusy,setProfileBusy]=useState(false)
  const [profileNotice,setProfileNotice]=useState('')
  async function runProfile(){
    if(!onProfile||profileBusy)return
    setProfileBusy(true);setError('');setProfileNotice('')
    try{
      const result=await onProfile()
      setData(await readDreamDashboard(person))
      if(!result||result.status==='no-material')setProfileNotice('还没有足够的新聊天或已导入记忆可整理，攒一攒再来。')
      else if(result.status==='success')setProfileNotice(result.traits?'整理完成，新增/更新 '+result.traits+' 项，待确认的在下面。':'整理完成，这次没有新的画像条目。')
      else if(result.status==='partial'||result.status==='empty')setProfileNotice('这次产出不完整（'+(result.reason||'缺摘要/画像')+'），证据已保留，会自动重试。')
      else if(result.status==='partial-accepted'||result.status==='empty-accepted')setProfileNotice('多次产出不完整，已接受并跳过这段证据（'+(result.reason||'')+'）。')
      else if(result.status==='failed')setProfileNotice('这次没整理成（'+(result.reason||'模型未完成')+'），已有画像不受影响，稍后会自动重试。')
      else setProfileNotice('画像整理正在进行，稍等。')
      if(result?.slotFallback)setProfileNotice(prev=>prev+'（整理模型槽位已失效，本轮已回退助手自己的模型。）')
    }catch(cause){setError(cause instanceof Error?cause.message:'画像整理启动失败')}
    finally{setProfileBusy(false)}
  }
  async function update(trait:ProfileTrait,action:'confirm'|'correct'|'delete') {
    let statement: string | undefined
    if (action !== 'delete' && !trait.evidence.some(ref=>ref.kind==='memory'||conversations.some(session=>session.id===ref.sessionId && session.messages.some(message=>message.id===ref.id)))) {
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
  const latestMode=latest?.mode
  const showDream=section!=='traits'
  const showTraits=section!=='dream'
  return <section className="memory-panel-section">
    {diagnostic&&<h4>做梦任务</h4>}
    {showDream&&<><p role="status">{latestMode ? modeLabel[latestMode] : '等待检测运行模式'}{latest && ' · '+jobs[latest.status]}</p>
    {latest?.reason && <p>{latest.reason}</p>}</>}
    {error && <p role="alert">{error}</p>}
    {showDream&&!diagnostic&&onRun&&<form className="memory-dream-schedule" aria-label="做梦时间" onSubmit={event=>{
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
    {showDream&&onRun && <button type="button" disabled={busy} onClick={()=>void run()}>{busy ? '做梦中…' : '立即做一个梦'}</button>}
    {showDream&&latest?.counts && <p>合并 {latest.counts.merged??'—'} · 归档 {latest.counts.archived??'—'} · 关联 {latest.counts.linked??'—'} · 摘要 {latest.summaryCount??'—'}</p>}
    {showDream&&!!data?.relations.length && <details><summary><span className="qj-disclosure-label">事实关联</span><QjChevron/></summary><ul>{data.relations.map(row=><li key={row.id}>
      {({merge:'已合并',observe:'疑似同一事件',link:'已关联'})[row.decision as 'merge'|'observe'|'link']} · 证据 {row.evidenceMessageIds.join('、')}
    </li>)}</ul></details>}
    {!diagnostic && data && <>
      {showDream&&<details><summary><span className="qj-disclosure-label">私密梦境回顾</span><small>{data.notes.length} 篇</small><QjChevron/></summary>
        {data.notes.map(note=><article key={note.id}><small>{new Date(note.createdAt).toLocaleString('zh-CN')} · {note.kind==='local-sketch'?'旧本机夜记':note.kind==='night-dream'?'夜梦回响':'梦境'}</small><p>{note.monologue}</p><p>{note.summary}</p></article>)}
      </details>}
      {showTraits&&<>
        <small>首次整理用已导入记忆和近期聊天打底，之后约每天增量；提议先待确认，你确认后才参与相处。整理失败不会动已有画像。</small>
        {onProfile&&<button type="button" disabled={profileBusy} onClick={()=>void runProfile()}>{profileBusy?'整理画像中…':'立即整理画像'}</button>}
        {profileNotice&&<p role="status">{profileNotice}</p>}
        {!data.traits.length&&<p>还没有画像条目。</p>}
        <small>「已确认」不等于每轮都注入：画像按话题相关优先、其余 6 小时轮换（用户 3 条+助手 1 条）；证据原文已滚出/被删的条目不参与注入，下方逐条标注。群聊聊出的画像证据同样可确认。</small>
        {Object.entries(subjects).map(([subject,title])=>{const rows=data.traits.filter(trait=>trait.subject===subject)
          const liveCount=rows.filter(trait=>trait.status!=='superseded').length
          return <details key={subject}><summary><span className="qj-disclosure-label">{title}</span><small>{liveCount} 项{rows.length>liveCount?'（另有 '+(rows.length-liveCount)+' 项已修订）':''}</small><QjChevron/></summary>
          {!rows.length&&<p><small>暂无</small></p>}
          {rows.map(trait=>{const evidenceLive=trait.evidence.some(ref=>ref.kind==='memory'||conversations.some(session=>session.id===ref.sessionId && session.messages.some(message=>message.id===ref.id)))
            return <article key={trait.id}>
            <p>{trait.statement} · {status[trait.status]}{trait.trigger?' · 触发：'+trait.trigger:''}
              {trait.status==='confirmed'&&evidenceLive?' · 已确认，轮换注入（非每轮）':''}
              {trait.status==='confirmed'&&!evidenceLive?' · 已确认但证据失效（原文不可用），不参与注入':''}
              {trait.status==='candidate'&&!evidenceLive?' · 证据原文不可用，暂无法确认':''}
            </p>
            <details><summary><span className="qj-disclosure-label">来源证据</span><small>{trait.evidenceMessageIds.length} 条</small><QjChevron/></summary>
              {trait.evidence.map(ref=>{
                if(ref.kind==='memory')return <p key={ref.id}>已导入/已生效记忆 · {ref.title||'记忆条目'}</p>
                const session=conversations.find(item=>item.id===ref.sessionId)
                const message=session?.messages.find(item=>item.id===ref.id)
                return <p key={ref.id}>{ref.role==='user' ? '用户' : '助手'} · {message?.content || '原文当前不可用'}</p>
              })}
            </details>
            {trait.status==='candidate' && <button type="button" onClick={()=>void update(trait,'confirm')}>确认</button>}
            {trait.status!=='superseded' && <button type="button" onClick={()=>void update(trait,'correct')}>纠正</button>}
            <button type="button" onClick={()=>void update(trait,'delete')}>删除</button>
          </article>})}
        </details>})}
      </>}
    </>}
  </section>
}
