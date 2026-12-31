import { useEffect, useState } from 'react'
import {useFailureNotice} from './useFailureNotice'
import { readDreamDashboard, type DreamDashboard } from './dreamStore.mjs'
import { DREAM_UPDATED } from './dreamRunner.mjs'
import { readDreamSchedule, writeDreamSchedule } from './memoryCoreStore.mjs'
import { TimeSelect } from './TimeSelect'

const jobs: Record<string,string> = {queued:'未完成',running:'运行中',success:'已完成',failed:'失败'}

// 夜梦回响面板：只剩夜梦本身（画像/整理已随旧管线删除）。
// 排程独立键 ai-home.nightDream.<person>，开关语义真实。
export function DreamPanel({person,onRun,diagnostic=false}:{
  person:string;conversations?:unknown[];onRun?:()=>Promise<unknown>;diagnostic?:boolean;section?:string
}) {
  const [data,setData]=useState<DreamDashboard|null>(null)
  const [error,setError]=useFailureNotice('夜梦')
  const [busy,setBusy]=useState(false)
  const [schedule,setSchedule]=useState(()=>readDreamSchedule(person))
  useEffect(()=>{
    let alive=true
    setSchedule(readDreamSchedule(person))
    const refresh=()=>void readDreamDashboard(person).then(value=>{if(alive)setData(value)}).catch(()=>{
      if(alive)setError('读取夜梦状态失败')
    })
    const changed=(event:Event)=>{if((event as CustomEvent).detail===person)refresh()}
    window.addEventListener(DREAM_UPDATED,changed)
    refresh()
    return ()=>{alive=false; window.removeEventListener(DREAM_UPDATED,changed)}
  },[person])
  async function run(){
    if(!onRun || busy)return
    setBusy(true); setError('')
    try {
      const result=await onRun()
      setData(await readDreamDashboard(person))
      if (!result) setError('今晚已做过梦，或任务正在运行。')
    } catch (cause) {setError(cause instanceof Error ? cause.message : '无法启动夜梦，请稍后重试。')}
    finally {setBusy(false)}
  }
  const patchSchedule=(next:{dreamEnabled:boolean;dreamTime:string})=>{
    setSchedule(next); writeDreamSchedule(person,next)
  }
  return <div className="dream-panel">
    <label>
      <input type="checkbox" checked={schedule.dreamEnabled}
        onChange={e=>patchSchedule({...schedule,dreamEnabled:e.target.checked})}/>
      每晚做梦（夜梦回响，梦是虚构、不进记忆）
    </label>
    <label>做梦时间
      <TimeSelect label="做梦时间" value={schedule.dreamTime} onChange={value=>patchSchedule({...schedule,dreamTime:value})}/>
    </label>
    {onRun&&<button type="button" disabled={busy} onClick={()=>void run()}>{busy?'做梦中…':'现在做一次梦'}</button>}
    {error&&<p role="alert">{error}</p>}
    {data?.notes?.slice(0,diagnostic?10:3).map(note=><article key={note.id}>
      <h4>{note.title||'夜梦'}{note.dreamDay?' · '+note.dreamDay:''}</h4>
      <p>{note.summary}</p>
    </article>)}
    {diagnostic&&data?.jobs?.map(job=><p key={job.id}>{jobs[job.status]||job.status}{job.reason?'：'+job.reason:''}</p>)}
  </div>
}
