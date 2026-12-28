import {useEffect,useMemo,useRef,useState,type CSSProperties,type ReactNode} from 'react'
import {IconMinus,IconPhone} from './icons'
import {phoneCallDuration,readPhoneCallHistory,type PhoneCallRecord} from './phoneCallHistory.mjs'
import {VoiceCall} from './VoiceCall'
import {NativePhonePanel} from './NativePhonePanel'
import {hasNativePhone} from './nativePhoneCall'
import {pushBackHandler} from './backStack.mjs'
import './PhoneCalls.css'

const pad=(value:number)=>String(value).padStart(2,'0')
function callDay(value:number){
  const date=new Date(value)
  return `${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}`
}
function callTime(value:number){
  const date=new Date(value)
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}
const callLength=(value:number)=>`${pad(Math.floor(value/60))}:${pad(value%60)}`
function labelFor(call:PhoneCallRecord){
  if(call.state==='missed')return '未接来电'
  const direction=call.direction==='incoming'?'来电':'去电'
  const status=({ringing:'待接听',connecting:'连接中',connected:'通话中',completed:'',declined:'已拒绝',cancelled:'已取消',failed:'未能完成'})[call.state]
  return direction+(status?' · '+status:'')
}

export function PhoneCallPage({assistantId,name,avatar,canCall,busy,version,activeId,onDial}:{
  assistantId:string;name:string;avatar:ReactNode;canCall:boolean;busy:boolean;version:number;activeId?:string;
  onDial:()=>void;
}){
  const days=useMemo(()=>{
    const groups=new Map<string,PhoneCallRecord[]>()
    for(const call of readPhoneCallHistory(assistantId,{activeId})){
      const date=callDay(call.createdAt)
      const rows=groups.get(date)
      if(rows)rows.push(call)
      else groups.set(date,[call])
    }
    return [...groups]
  },[assistantId,version,activeId])
  return <section className="phone-call-page" aria-label="电话">
    <header className="phone-call-page-header">
      <span className="phone-call-avatar" aria-hidden="true">{avatar}</span>
      <h2>{name}</h2>
    </header>
    <section className="phone-call-history" aria-label="通话记录">
      <h3>通话记录</h3>
      {days.length===0?<p className="phone-call-empty">暂无通话记录</p>:days.map(([date,rows])=>
        <section className="phone-call-day" key={date} aria-label={date}>
          <h4><time dateTime={date}>{date}</time></h4>
          <ul>{rows.map(call=>
            <li className="phone-call-history-row" key={call.id}>
              <span className="phone-call-history-meta">
                <b data-state={call.state}>{labelFor(call)}</b><time dateTime={new Date(call.createdAt).toISOString()}>{callTime(call.createdAt)}</time>
              </span><span className="phone-call-length" aria-label={'时长 '+callLength(phoneCallDuration(call))}>{callLength(phoneCallDuration(call))}</span>
            </li>)}</ul>
        </section>)}
    </section>
    {!canCall&&<p role="status">请先在模型管理配置该助手的语音与听觉线路。</p>}
    <footer className="phone-call-footer">
      <button data-icon-action="" type="button" className="phone-call-dial" aria-label="发起通话" title={canCall?"发起通话":"请先配置语音与听觉"} disabled={!canCall||busy} onClick={onDial}><IconPhone size={19}/></button>
    </footer>
  </section>
}

export function PhoneCallOverlay({call,name,avatar,now,theme,onAccept,onClose,onMinimize,onConnected,onStopped,onTurn,realtimeAsr}:{
  call:PhoneCallRecord; name:string; avatar:ReactNode; now:number; theme?:CSSProperties;
  onAccept:()=>void;onClose:()=>void;onMinimize:()=>void;onConnected:()=>void;onStopped:(message:string)=>void;
  onTurn:(file:File,signal:AbortSignal,hooks?:any)=>Promise<Blob|null>;realtimeAsr?:any;
}){
  const ref=useRef<HTMLDialogElement>(null)
  const avatarRef=useRef<HTMLSpanElement>(null)
  const [expanded,setExpanded]=useState(true)
  const native=hasNativePhone()
  const ringing=call.state==='ringing'
  function minimize(){setExpanded(false);onMinimize()}
  const backRef=useRef<()=>void>(()=>{})
  backRef.current=ringing?onClose:minimize
  useEffect(()=>{
    const dialog=ref.current
    if(!dialog||!expanded)return
    const previouslyFocused=document.activeElement instanceof HTMLElement?document.activeElement:null
    if(!dialog.open){if(typeof dialog.showModal==='function')dialog.showModal();else dialog.setAttribute('open','')}
    const unregister=pushBackHandler(()=>{backRef.current();return true})
    return()=>{
      unregister()
      if(dialog.open){if(typeof dialog.close==='function')dialog.close();else dialog.removeAttribute('open')}
      if(previouslyFocused?.isConnected)previouslyFocused.focus()
    }
  },[expanded])
  const duration=callLength(phoneCallDuration(call,now))
  return <><dialog ref={ref} className={'phone-call-modal assistant-theme-scope'+(ringing?'':' phone-call-full')} style={theme}
      aria-label={ringing?'模拟来电':'语音通话'} onCancel={e=>{e.preventDefault();backRef.current()}}>
    {!ringing&&<button type="button" className="phone-call-minimize" data-icon-action="" aria-label="最小化通话" onClick={minimize}><IconMinus size={19}/></button>}
    <header className="phone-call-modal-heading">
      <span ref={avatarRef} className="phone-call-avatar" aria-hidden="true">{avatar}</span>
      <h2>{name}</h2>
      {!ringing&&<p className="phone-live-time"><time>{duration}</time></p>}
      {ringing&&<p>模拟来电</p>}
    </header>
    {ringing?<><p className="phone-call-consent">接听后才会启用麦克风。</p><div className="phone-call-ringing-actions">
      <button type="button" className="phone-call-decline" onClick={onClose}><IconPhone size={16}/>拒绝</button>
      <button type="button" className="phone-call-primary" onClick={onAccept}><IconPhone size={16}/>接听</button>
    </div></>:native?<NativePhonePanel id={call.id} name={name} avatar={avatarRef} themeRoot={ref}
      onTurn={onTurn} onClose={onClose} onConnected={onConnected} onStopped={onStopped} onRestore={()=>setExpanded(true)}/>
      :<VoiceCall autoStart assistantId={call.assistantId} realtimeAsr={realtimeAsr} onTurn={onTurn} onClose={onClose} onConnected={onConnected} onStopped={onStopped}/>}
  </dialog>
  {!expanded&&<button type="button" className="phone-call-mini assistant-theme-scope" style={theme} aria-label={'返回 '+name+' 的通话'} onClick={()=>setExpanded(true)}>
    <span className="phone-call-avatar" aria-hidden="true">{avatar}</span><time>{duration}</time>
  </button>}
  </>
}
