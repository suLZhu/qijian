// Native Android setup guide. The app never changes permission state itself.
import { useEffect, useId, useRef, useState } from 'react'
import './UiDialog.css'
import './SystemSetup.css'
import { useDialogLayer } from './useDialogLayer'
import { readSystemCapabilities, registerSystemHandlers, openSystemSetting, systemBridgeAvailable } from './nativeSystem.mjs'
import { normalizeCapabilities } from './systemCapabilities.mjs'
import { missingSetupRows } from './systemSetup.mjs'
import { recordUserNotice } from './safeMode.mjs'

export function SystemSetupSheet({active}:{active:boolean}){
  const [caps,setCaps]=useState<ReturnType<typeof normalizeCapabilities>|null>(null)
  const [dismissed,setDismissed]=useState(false)
  // 35：首次打开时原生状态可能先报缺权限、随即纠正，引导层闪一下就没。
  // 缺项连续两次读到（间隔约 1.2s）才显示，瞬时误报不闪屏。
  const [confirmed,setConfirmed]=useState(false)
  const [choice,setChoice]=useState('')
  const [error,setError]=useState('')
  const modal=useRef<HTMLDivElement>(null)
  const titleId=useId(),introId=useId(),groupId=useId()

  useEffect(()=>{
    if(!active||!systemBridgeAvailable())return
    let alive=true
    const read=()=>{
      if(!alive)return
      try{
        const state=normalizeCapabilities(readSystemCapabilities())
        if(state.available)setCaps(state)
      }catch{/* Keep the last known state until the native bridge responds. */}
    }
    // Wait for the first frame and any OS notification prompt.
    const timer=window.setTimeout(read,900)
    const confirmTimer=window.setTimeout(()=>{read();setConfirmed(true)},2100)
    const unregister=registerSystemHandlers({onStatusChanged:read})
    const onVisible=()=>{if(!document.hidden)read()}
    document.addEventListener('visibilitychange',onVisible)
    window.addEventListener('focus',onVisible)
    return()=>{
      alive=false
      window.clearTimeout(timer)
      window.clearTimeout(confirmTimer)
      unregister()
      document.removeEventListener('visibilitychange',onVisible)
      window.removeEventListener('focus',onVisible)
    }
  },[active])

  const missing=missingSetupRows(caps)
  const selected=missing.find(row=>row.id===choice)||missing[0]
  const visible=!!(active&&confirmed&&!dismissed&&selected)
  const dismiss=()=>setDismissed(true)
  useDialogLayer(modal,dismiss,{active:visible,initialFocus:'.setup-dismiss'})

  if(!visible)return null
  return <div className="qj-dialog-overlay setup-scrim" onClick={event=>{if(event.target===event.currentTarget)dismiss()}}>
    <div ref={modal} tabIndex={-1} className="qj-dialog-card setup-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={introId}>
      <b id={titleId} className="qj-dialog-title setup-title">系统提醒权限</b>
      <div className="qj-dialog-body setup-body">
        <p id={introId} className="setup-intro">未开启的权限可能影响定时提醒。选一项去设置，返回后会刷新状态。</p>
        <fieldset className="setup-list">
          <legend>待设置权限</legend>
          {missing.map(row=><label className="setup-row" key={row.id}>
            <input type="radio" name={groupId} aria-label={row.label} aria-description={row.hint} tabIndex={row.id===selected.id?0:-1} checked={row.id===selected.id} onChange={()=>{setChoice(row.id);setError('')}}/>
            <span className="setup-row-text"><b>{row.label}</b><small>{row.status}</small></span>
          </label>)}
        </fieldset>
        {error&&<p className="setup-error" role="status">{error}</p>}
      </div>
      <div className="qj-dialog-actions setup-actions">
        <button type="button" className="setup-later setup-dismiss" onClick={dismiss}>暂不</button>
        <button type="button" className="qj-dialog-primary" onClick={()=>{
          setError('')
          if(!openSystemSetting(selected.id,false,selected.sdk)){const text='暂时无法打开系统设置，可稍后从「工具箱 → 权限」进入。';setError(text);recordUserNotice(text,'短暂提示 · 系统权限')}
        }}>去设置</button>
      </div>
    </div>
  </div>
}
