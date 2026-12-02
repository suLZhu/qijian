import { useEffect, useState } from 'react'
import { confirmDialog } from './uiDialog'
import {
  applyFixedRestore,bindFixedDirectory,FIXED_MEMORY_CHANGED,findFixedRestore,fixedDirectoryStatus,
  saveFixedDirectory,type FixedDirectoryStatus,
} from './fixedMemoryDirectory.mjs'

export function FixedMemoryPanel({canRestore}: {canRestore:()=>boolean}) {
  const [status,setStatus]=useState<FixedDirectoryStatus|null>(null)
  const [busy,setBusy]=useState(false)
  const [message,setMessage]=useState('')
  const [error,setError]=useState('')
  useEffect(()=>{
    let active=true
    const refresh=()=>void fixedDirectoryStatus().then(value=>{if(active)setStatus(value)}).catch(()=>{
      if(active)setStatus({available:true,bound:false,error:'暂时无法读取目录授权'})
    })
    refresh()
    window.addEventListener(FIXED_MEMORY_CHANGED,refresh)
    window.addEventListener('focus',refresh)
    return ()=>{active=false;window.removeEventListener(FIXED_MEMORY_CHANGED,refresh);window.removeEventListener('focus',refresh)}
  },[])
  async function perform(action:'bind'|'backup'|'restore') {
    if(busy)return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      if(action==='bind') {
        const result=await bindFixedDirectory()
        if (result && typeof result==='object' && 'cancelled' in result) return
        const next=await fixedDirectoryStatus()
        if (next.bound && !next.active) {
          if (next.hasBackups) setMessage('目录已有备份。请先恢复，或明确选择立即备份。')
          else {
            await saveFixedDirectory({manual:true})
            setMessage('目录已绑定，首次备份已通过回读校验。')
          }
        }
      } else if(action==='backup') {
        if (status && !status.active && !await confirmDialog({title:'启用固定目录备份',message:'将当前本机库写入此目录并开始自动导出。若刚重装且希望找回旧数据，请先取消并选择恢复。',confirmLabel:'立即备份'})) return
        await saveFixedDirectory({manual:true})
        setMessage('备份已写入并通过回读校验。')
      } else {
        if(!canRestore()) throw new Error('聊天或做梦任务正在运行，请结束后恢复')
        const candidate=await findFixedRestore()
        if(!await confirmDialog({title:'从固定目录恢复',message:'将使用 '+new Date(candidate.createdAt).toLocaleString('zh-CN')+' 的快照与已提交增量日志覆盖当前本机记忆和会话。是否继续？',confirmLabel:'校验并恢复',danger:true}))return
        await applyFixedRestore(candidate,{verify:canRestore})
        location.reload()
      }
    } catch(cause){setError(cause instanceof Error ? cause.message : '固定目录操作未完成')}
    finally{
      setBusy(false)
      void fixedDirectoryStatus().then(setStatus).catch(()=>{})
    }
  }
  if(!status)return null
  return <section className="memory-panel-section">
    <h4>固定存储目录</h4>
    <p role="status">{status.bound ? status.path || 'Qijian_Memory' : '当前使用应用私有存储'}</p>
    {status.bound && !status.active && <p>选择恢复旧备份，或先创建备份以启用自动同步。</p>}
    {status.lastBackup && <p>最近校验通过的备份 · {new Date(status.lastBackup).toLocaleString('zh-CN')}</p>}
    {(error || status.error) && <p role="alert">{error || status.error}</p>}
    {message && <p role="status">{message}</p>}
    {status.available ? <div className="memory-form-actions">
      <button type="button" onClick={()=>void perform('bind')} disabled={busy}>{status.bound ? '重新选择目录' : '一键绑定固定存储目录'}</button>
      {status.bound && <>
        <button type="button" onClick={()=>void perform('backup')} disabled={busy}>立即备份</button>
        <button type="button" onClick={()=>void perform('restore')} disabled={busy}>从固定目录恢复</button>
      </>}
    </div> : <p>在 Android APK 中可一键绑定 Documents/Qijian_Memory。</p>}
  </section>
}
