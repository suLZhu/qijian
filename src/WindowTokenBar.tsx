import {useMemo,useState} from 'react'
import {confirmDialog} from './uiDialog'
import {
  WINDOW_TOKEN_DISMISSED_KEY,WINDOW_TOKEN_THRESHOLD_KEY,WINDOW_TOKEN_THRESHOLDS,
  estimateWindowTokens,formatWindowTokens,readWindowTokenThreshold,windowTokenState,
} from './windowTokens.mjs'
import './WindowTokenBar.css'

function readDismissed(conversationId:string){
  try{
    const raw=JSON.parse(localStorage.getItem(WINDOW_TOKEN_DISMISSED_KEY)||'{}')
    return Number(raw?.[conversationId])||0
  }catch{return 0}
}

export function WindowTokenBar({conversationId,messages,radio,onArchiveAndStartNew}:{
  conversationId:string
  messages:readonly unknown[]
  radio?:boolean
  onArchiveAndStartNew?:()=>void
}){
  const [threshold,setThreshold]=useState(()=>readWindowTokenThreshold(localStorage))
  const [dismissedAt,setDismissedAt]=useState(()=>readDismissed(conversationId))
  const [open,setOpen]=useState(false)
  const tokens=useMemo(()=>estimateWindowTokens(messages),[messages])
  const state=windowTokenState(tokens,threshold,dismissedAt)
  if(!conversationId)return null

  const chooseThreshold=(value:number)=>{
    setThreshold(value)
    try{localStorage.setItem(WINDOW_TOKEN_THRESHOLD_KEY,String(value))}catch{/* 本次会话仍生效 */}
  }
  const dismiss=()=>{
    setDismissedAt(tokens)
    try{
      const raw=JSON.parse(localStorage.getItem(WINDOW_TOKEN_DISMISSED_KEY)||'{}')
      raw[conversationId]=tokens
      localStorage.setItem(WINDOW_TOKEN_DISMISSED_KEY,JSON.stringify(raw))
    }catch{/* 本次会话仍生效 */}
  }
  const archive=async()=>{
    const accepted=await confirmDialog({
      title:'归档并开新窗',
      message:'这个窗口约 '+formatWindowTokens(tokens)+' tokens。归档后它会收起来，原文还在、助手仍能搜到；接下来在新窗口继续聊。',
      confirmLabel:'归档并开新窗',
    })
    if(accepted)onArchiveAndStartNew?.()
  }

  const progress=state.ratio*100
  const label='本窗约 '+formatWindowTokens(tokens)+' tokens'+(threshold?'，换窗提醒阈值 '+formatWindowTokens(threshold):'，换窗提醒已关闭')
  return <div className={'qj-window-tokens'+(state.over?' is-over':'')} data-radio-rail={radio||undefined}>
    <button type="button" className="qj-window-tokens-main" aria-expanded={open}
      aria-label={label} title={label} onClick={()=>setOpen(v=>!v)}>
      {radio
        ? <svg className="qj-window-tokens-circuit" viewBox="0 0 390 12" preserveAspectRatio="none" aria-hidden="true">
            <path d="M3 8h86l6-5h38l6 5h92l5-4h95l5 4h49" pathLength="100" strokeDasharray={progress+' 110'}/>
          </svg>
        : <span className="qj-window-tokens-track" aria-hidden="true"><i style={{inlineSize:progress+'%'}}/></span>}
    </button>
    {state.remind&&onArchiveAndStartNew&&!open&&<div className="qj-window-tokens-notice" role="status">
      <span className="qj-window-tokens-hint">这扇窗快聊满了</span>
      <button type="button" className="qj-window-tokens-later" onClick={dismiss}>稍后</button>
      <button type="button" className="qj-window-tokens-archive" onClick={()=>void archive()}>归档并开新窗</button>
    </div>}
    {open&&<div className="qj-window-tokens-panel" role="group" aria-label="换窗提醒阈值">
      <strong>本窗约 {formatWindowTokens(tokens)} tokens</strong>
      <small>整个窗口累计内容的本地估算；每轮实际发送仍是最近消息加记忆注入。到了阈值提醒你归档换新窗，归档原文仍可搜。</small>
      <div className="qj-window-tokens-options">
        {WINDOW_TOKEN_THRESHOLDS.map(value=><button key={value} type="button" aria-pressed={threshold===value}
          className={threshold===value?'is-active':undefined} onClick={()=>chooseThreshold(value)}>
          {value?formatWindowTokens(value):'关闭提醒'}
        </button>)}
      </div>
      {onArchiveAndStartNew&&<button type="button" className="qj-window-tokens-archive-now" onClick={()=>void archive()}>现在归档并开新窗</button>}
    </div>}
  </div>
}
