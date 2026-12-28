import {useEffect,useRef,useState} from 'react'
import {activePhoneCall,makePhoneCall,savePhoneCall,transitionPhoneCall,type PhoneCallAction,type PhoneCallRecord} from './phoneCallHistory.mjs'
import {subscribeIncomingAssistantCalls} from './phoneCallEvents'
import {hasNativePhone} from './nativePhoneCall'
import {incomingCallAllowed} from './autonomyPulse.mjs'

type CallOptions={
  canCall:(id:string)=>boolean
  hasAssistant:(id:string)=>boolean
  resolveConversation:(id:string,preferredId?:string)=>string|null
  onOpening:()=>void
}

export function usePhoneCalls(options:CallOptions){
  const optionsRef=useRef(options)
  optionsRef.current=options
  const current=useRef<PhoneCallRecord|null>(null)
  const [active,setActive]=useState<PhoneCallRecord|null>(null)
  const [notice,setNotice]=useState('')
  const [version,setVersion]=useState(0)
  const [now,setNow]=useState(Date.now)

  function commit(call:PhoneCallRecord){
    const saved=savePhoneCall(call)
    const next=activePhoneCall(call)?call:null
    current.current=next
    setActive(next)
    setVersion(value=>value+1)
    setNow(Date.now())
    if(!saved)setNotice('本机存储不可用，通话记录未保存。')
  }

  function change(id:string,action:PhoneCallAction,conversationId=''){
    const call=current.current
    if(!call||call.id!==id)return
    const next=transitionPhoneCall(call,action,Date.now(),conversationId)
    if(next!==call)commit(next)
  }

  function dial(assistantId:string,preferredId?:string){
    const config=optionsRef.current
    if(current.current||!config.canCall(assistantId)||!config.hasAssistant(assistantId)||document.hidden)return false
    let conversationId:string|null=null
    try{conversationId=config.resolveConversation(assistantId,preferredId)}catch{/* Surface an unavailable conversation below. */}
    if(!conversationId){setNotice('没有可用的会话，请先新建聊天。');return false}
    setNotice('')
    config.onOpening()
    commit(makePhoneCall({assistantId,conversationId,direction:'outgoing'}))
    return true
  }

  function accept(id:string){
    const call=current.current
    if(!call||call.id!==id||call.state!=='ringing')return
    if(Date.now()>=(call.deadlineAt??0)){change(id,'timeout');return}
    const config=optionsRef.current
    let conversationId:string|null=null
    if(config.canCall(call.assistantId)&&config.hasAssistant(call.assistantId)&&(call.direction!=='incoming'||incomingCallAllowed(call.assistantId))){
      try{conversationId=config.resolveConversation(call.assistantId,call.conversationId||undefined)}catch{/* No session to accept. */}
    }
    if(!conversationId){setNotice('没有可用的会话，无法接听。');change(id,'error');return}
    config.onOpening()
    change(id,'accept',conversationId)
  }

  useEffect(()=>{
    const unsubscribe=subscribeIncomingAssistantCalls(request=>{
      const config=optionsRef.current
      if(current.current||!config.canCall(request.assistantId)||!incomingCallAllowed(request.assistantId)||!config.hasAssistant(request.assistantId)||document.hidden)return false
      setNotice('')
      config.onOpening()
      // Do not create a chat or start microphone capture while merely ringing.
      commit(makePhoneCall({...request,direction:'incoming'}))
      return true
    })
    function interrupt(){
      const call=current.current
      if(call)change(call.id,'interrupt')
    }
    function visibility(){
      if(!document.hidden)return
      const call=current.current
      // The Android microphone service owns an explicitly started call, not a ringing invitation.
      if(call&&(call.state==='ringing'||!hasNativePhone()))interrupt()
    }
    window.addEventListener('pagehide',interrupt)
    document.addEventListener('visibilitychange',visibility)
    return ()=>{
      unsubscribe()
      window.removeEventListener('pagehide',interrupt)
      document.removeEventListener('visibilitychange',visibility)
      const call=current.current
      if(call){savePhoneCall(transitionPhoneCall(call,'interrupt'));current.current=null}
    }
  },[])

  useEffect(()=>{
    if(active?.state!=='ringing')return
    const id=active.id
    const deadline=active.deadlineAt??Date.now()
    let timer:number
    const expire=()=>{
      const remaining=deadline-Date.now()
      if(remaining>0)timer=window.setTimeout(expire,remaining)
      else change(id,'timeout')
    }
    timer=window.setTimeout(expire,Math.max(0,deadline-Date.now()))
    return ()=>window.clearTimeout(timer)
  },[active?.id,active?.state,active?.deadlineAt])

  useEffect(()=>{
    if(active?.state!=='connected')return
    const id=active.id
    const timer=window.setInterval(()=>{
      const at=Date.now()
      setNow(at)
      const call=current.current
      if(call?.id===id&&at-call.updatedAt>=4000){
        const checkpoint=transitionPhoneCall(call,'checkpoint',at)
        current.current=checkpoint
        savePhoneCall(checkpoint)
      }
    },1000)
    return ()=>window.clearInterval(timer)
  },[active?.id,active?.state])

  function dismiss(){
    const id=current.current?.id
    if(!id)return false
    change(id,'dismiss')
    return true
  }

  function fail(id:string,message:string){
    if(current.current?.id!==id)return
    setNotice(message||'语音通话未能继续。')
    change(id,'error')
  }

  return {active,accept,change,dial,dismiss,fail,notice,clearNotice:()=>setNotice(''),version,now}
}
