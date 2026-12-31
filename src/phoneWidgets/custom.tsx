import {useEffect,useMemo,useRef,useState} from 'react'
import {useFailureNotice} from '../useFailureNotice'
import {handleWidgetRequest,readWidgetInitialState,sharedWidgetStorageId,widgetStorageKey} from '../widgetContext.mjs'
import {normalizeSandboxConfig} from '../sandboxCard.mjs'
import {normalizeWidgetCommand,normalizeWidgetState,runWidgetJob,type WidgetBridge,type WidgetEventKind,type WidgetJson,type WidgetUpdateCommand} from '../phoneWidgetBridge.mjs'
import {centralSet} from '../centralWriteGate.mjs'
import {SandboxCard} from '../SandboxCard'

// 自定义微件与聊天 HTML 卡共用真沙盒（SandboxCard）：JS 在卡内 DOM 里跑，
// 普通网页写法与旧 data-action 协议都通。本文件只留微件特有部分：
// 存档范围、realtime 授权与回传、助手指令下发。
const commandChanged='qijian:widget-command'
const requests=new Map<string,Set<AbortController>>()
let requestClock=0
const readGrant=(key:string)=>{try{return localStorage.getItem(key)}catch{return null}}
type CachedInteraction={config:string;opened:boolean;at:number;command?:WidgetUpdateCommand}
function readInteraction(key:string,config:string):CachedInteraction|null{
  try{
    const value=JSON.parse(localStorage.getItem(key)||'null')
    if(value?.config!==config||value.opened!==true||!Number.isFinite(value.at))return null
    return {config,opened:true,at:value.at,command:normalizeWidgetCommand(value.command,'custom')||undefined}
  }catch{return null}
}

type WidgetProps={person:string;id:string;state:Record<string,unknown>;onEvent?:WidgetBridge;shared?:boolean;actor?:string}
export function CustomSandboxWidget(props:WidgetProps){
  // Two assistants may have identical component IDs and config. Never reuse
  // the same card (with its old context) across either scope boundary.
  return <WidgetFrame key={JSON.stringify([props.person,props.id,!!props.shared,props.actor])} {...props}/>
}
function WidgetFrame({person,id,state,onEvent,shared=false}:WidgetProps){
  const callback=useRef(onEvent)
  callback.current=onEvent
  // IDs of mounted widgets cannot contain ':', so this bucket cannot alias an existing private app.
  const storeId=shared?sharedWidgetStorageId(id):id
  const key=widgetStorageKey(person,storeId)
  const interactiveGrantKey=key+'.interactive.grant',runtimeKey=key+'.interactive-state'
  const configKey=JSON.stringify(normalizeSandboxConfig(state.config))
  const config=useMemo(()=>normalizeSandboxConfig(JSON.parse(configKey)),[configKey])
  const [interactiveGrant,setInteractiveGrant]=useState(()=>readGrant(interactiveGrantKey))
  const canInteract=config.realtime===true&&!!onEvent
  const interactive=canInteract&&interactiveGrant===configKey
  const sessionId=useMemo(()=>crypto.randomUUID(),[configKey])
  const [error,setError]=useFailureNotice('小手机微件')
  const [commands,setCommands]=useState<WidgetUpdateCommand[]>([])
  const seenCommandAtRef=useRef(0)
  const seenRef=useRef(new Set<string>())
  const receivedRef=useRef(0)
  const lastUserActionRef=useRef(0)
  const inFlightRef=useRef(0)
  const contextRequestRef=useRef<ReturnType<typeof handleWidgetRequest>|undefined>(undefined)
  const nextTime=()=>requestClock=Math.max(Date.now(),requestClock+1)

  const relay=(kind:WidgetEventKind,action:string|undefined,value:WidgetJson,sequence:string)=>{
    const bridge=callback.current
    if(!bridge||!interactive||readGrant(interactiveGrantKey)!==configKey)return
    const at=nextTime()
    setError('')
    void runWidgetJob(runtimeKey+':'+kind,async()=>{
      if(readGrant(interactiveGrantKey)!==configKey)return
      const controller=new AbortController()
      const current=requests.get(runtimeKey)??new Set()
      current.add(controller)
      requests.set(runtimeKey,current)
      let timeout:ReturnType<typeof setTimeout>|undefined
      try{
        const expires=new Promise<never>((_,reject)=>{
          timeout=setTimeout(()=>controller.abort(Error('微件互动等待超时')),45000)
          controller.signal.addEventListener('abort',()=>reject(controller.signal.reason),{once:true})
        })
        const response=await Promise.race([bridge({kind,game:'custom',person,widgetId:id,shared,sessionId,eventId:sessionId+':'+sequence,action,state:value},controller.signal),expires])
        if(readGrant(interactiveGrantKey)!==configKey||controller.signal.aborted)return
        const next=normalizeWidgetCommand(response,'custom')
        if(!next)throw Error('助手没有返回有效互动回复，请再试一次')
        const previous=readInteraction(runtimeKey,configKey)
        if(previous&&previous.at>at)return
        centralSet(localStorage,runtimeKey,JSON.stringify({config:configKey,opened:true,at,command:next}))
        if(next){
          seenCommandAtRef.current=Math.max(seenCommandAtRef.current,at)
          setCommands(old=>[...old,next])
          window.dispatchEvent(new CustomEvent(commandChanged,{detail:runtimeKey}))
        }
      }finally{
        clearTimeout(timeout)
        current.delete(controller)
        if(!current.size)requests.delete(runtimeKey)
      }
    }).catch(error=>{if(readGrant(interactiveGrantKey)===configKey)setError(error instanceof Error?error.message:'微件互动失败，请重试')})
  }
  const relayRef=useRef(relay)
  relayRef.current=relay

  useEffect(()=>{
    if(!interactive)return
    const publishSaved=(event?:CustomEvent<string>)=>{
      if(event&&event.detail!==runtimeKey)return
      if(readGrant(interactiveGrantKey)!==configKey)return
      const saved=readInteraction(runtimeKey,configKey)
      if(saved?.command&&saved.at>seenCommandAtRef.current){
        seenCommandAtRef.current=saved.at
        setCommands(old=>[...old,saved.command!])
      }
    }
    const receive=(event:Event)=>publishSaved(event as CustomEvent<string>)
    window.addEventListener(commandChanged,receive)
    if(!readInteraction(runtimeKey,configKey))relayRef.current('app_opened',undefined,null,'open')
    else publishSaved()
    return ()=>window.removeEventListener(commandChanged,receive)
  },[interactive,configKey,interactiveGrantKey,runtimeKey])

  return <div className="phone-custom-widget">
    <SandboxCard title={typeof state.title==='string'?state.title:undefined}
      html={config.html} css={config.css} js={config.js} realtime={config.realtime===true}
      loadInitialState={()=>readWidgetInitialState(localStorage,person,storeId)} commands={commands}
      onRequest={(op,requestKey,value)=>{
        if(inFlightRef.current>=8)return Promise.reject(Error('微件请求太多，请稍后重试'))
        inFlightRef.current++
        const work=op==='context'&&!shared
          ?(contextRequestRef.current??=handleWidgetRequest({op,key:requestKey,value},{person,id:storeId,approved:true})
              .finally(()=>{contextRequestRef.current=undefined}))
          :handleWidgetRequest({op,key:requestKey,value},{person,id:storeId,approved:!shared})
        return work.finally(()=>{inFlightRef.current--})
      }}
      onRealtime={message=>{
        if(!interactive)return
        // 桥已验 source/token；这里再验字段形状与频次，防卡内脚本刷回传。
        if(!['user_action','game_finished'].includes(message.event))return
        if(typeof message.action!=='string'||!/^[\p{L}\p{N}_:-]{1,48}$/u.test(message.action))return
        if(!Number.isSafeInteger(message.clickId)||message.clickId<1)return
        let value:WidgetJson
        try{value=normalizeWidgetState(message.state)}catch{return}
        const click=message.cardRunId+':'+message.clickId+':'+message.event
        if(seenRef.current.has(click)||receivedRef.current>=80)return
        receivedRef.current++
        seenRef.current.add(click)
        const now=Date.now()
        if(message.event==='user_action'&&now-lastUserActionRef.current<600)return
        if(message.event==='user_action')lastUserActionRef.current=now
        relay(message.event as WidgetEventKind,message.action,value,'click:'+click)
      }}/>
    {error&&<p role="alert">{error}</p>}
    {canInteract&&<label><input type="checkbox" checked={interactive} onChange={event=>{
      try{
        const enabled=event.target.checked
        centralSet(localStorage,interactiveGrantKey,enabled?configKey:'')
        if(!enabled)requests.get(runtimeKey)?.forEach(controller=>controller.abort())
        setInteractiveGrant(enabled?configKey:null)
      }catch{/* Keep the previous preference if persistence failed. */}
    }}/>允许把此微件互动数据发给当前助手</label>}
  </div>
}
