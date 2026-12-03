import {useEffect,useMemo,useRef,useState} from 'react'
import DOMPurify from 'dompurify'
import {handleWidgetRequest,widgetMessage,widgetStorageKey} from '../widgetContext.mjs'
import {normalizeSandboxConfig,sandboxDocument} from '../sandboxWidget.mjs'
import {normalizeWidgetCommand,parseWidgetRealtimeMessage,runWidgetJob,type WidgetBridge,type WidgetEventKind,type WidgetJson,type WidgetUpdateCommand} from '../phoneWidgetBridge.mjs'

const realtimeChannel='qijian-widget-realtime-v1'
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

export function CustomSandboxWidget({person,id,state,onEvent}:{person:string;id:string;state:Record<string,unknown>;onEvent?:WidgetBridge}) {
  const frame=useRef<HTMLIFrameElement>(null)
  const callback=useRef(onEvent)
  callback.current=onEvent
  const key=widgetStorageKey(person,id)
  const grantKey=key+'.grant',interactiveGrantKey=key+'.interactive.grant',runtimeKey=key+'.interactive-state'
  const configKey=JSON.stringify(normalizeSandboxConfig(state.config))
  const config=useMemo(()=>normalizeSandboxConfig(JSON.parse(configKey)),[configKey])
  const [grant,setGrant]=useState(()=>readGrant(grantKey))
  const [interactiveGrant,setInteractiveGrant]=useState(()=>readGrant(interactiveGrantKey))
  const allow=grant===configKey
  const canInteract=config.realtime===true&&!!onEvent
  const interactive=canInteract&&interactiveGrant===configKey
  const [theme,setTheme]=useState<Record<string,string>>({})
  const themeKey=JSON.stringify(theme)
  const token=useMemo(()=>crypto.randomUUID(),[configKey,themeKey])
  const sessionId=useMemo(()=>crypto.randomUUID(),[configKey])
  const nextTime=()=>requestClock=Math.max(Date.now(),requestClock+1)
  useEffect(()=>{
    const shell=frame.current?.closest('.qj-preview') || document.documentElement
    const root=frame.current?.closest('.assistant-theme-scope') || shell
    const themeTokens={ink:'text-primary',surface:'bg-surface',line:'border-color',field:'bg-subtle',muted:'text-secondary',radius:'radius-control'}
    const refresh=()=>{
      const css=getComputedStyle(root)
      const next=Object.fromEntries(Object.entries(themeTokens).map(([key,alias])=>
        ['--'+key,(css.getPropertyValue('--'+alias)||css.getPropertyValue('--'+key)).trim()]))
      next['--font-family']=css.fontFamily
      setTheme(old=>JSON.stringify(old)===JSON.stringify(next)?old:next)
    }
    refresh()
    const observer=new MutationObserver(refresh)
    for(const element of new Set([root,shell,document.documentElement])){
      observer.observe(element,{attributes:true,attributeFilter:['style','class','data-theme']})
    }
    return ()=>observer.disconnect()
  },[])
  const srcDoc=useMemo(()=>sandboxDocument({...config,token,theme,html:DOMPurify.sanitize(config.html,{
    ALLOWED_TAGS:['div','span','p','strong','em','small','section','ul','li','button','input','textarea','label','select','option','output','br'],
    ALLOWED_ATTR:['class','id','type','placeholder','aria-label','value','data-action','data-input','data-output','disabled','checked'],ALLOW_DATA_ATTR:false,
  })}),[config,token,theme])

  const restoreCommand=()=>{
    if(!interactive||readGrant(interactiveGrantKey)!==configKey)return
    const saved=readInteraction(runtimeKey,configKey)
    if(saved?.command)frame.current?.contentWindow?.postMessage({channel:realtimeChannel,token,kind:'command',command:saved.command},'*')
  }
  useEffect(()=>{
    let active=true, inFlight=0,lastUserAction=0,received=0
    const seen=new Set<string>()
    function relay(kind:WidgetEventKind,action:string|undefined,value:WidgetJson,sequence:string){
      const bridge=callback.current
      if(!bridge||!interactive||readGrant(interactiveGrantKey)!==configKey)return
      const at=nextTime()
      void runWidgetJob(runtimeKey+':'+kind,async()=>{
        if(readGrant(interactiveGrantKey)!==configKey)return
        const controller=new AbortController()
        const current=requests.get(runtimeKey)??new Set()
        current.add(controller)
        requests.set(runtimeKey,current)
        let timeout:ReturnType<typeof setTimeout>|undefined
        try{
          const expires=new Promise<never>((_,reject)=>{
            timeout=setTimeout(()=>controller.abort(Error('微件互动等待超时')),12000)
            controller.signal.addEventListener('abort',()=>reject(controller.signal.reason),{once:true})
          })
          const response=await Promise.race([bridge({kind,game:'custom',person,widgetId:id,sessionId,eventId:sessionId+':'+sequence,action,state:value},controller.signal),expires])
          if(readGrant(interactiveGrantKey)!==configKey||controller.signal.aborted)return
          const command=normalizeWidgetCommand(response,'custom')
          const previous=readInteraction(runtimeKey,configKey)
          if(previous&&previous.at>at)return
          localStorage.setItem(runtimeKey,JSON.stringify({config:configKey,opened:true,at,command:command||previous?.command}))
          if(command)window.dispatchEvent(new CustomEvent(commandChanged,{detail:runtimeKey}))
        }finally{
          clearTimeout(timeout)
          current.delete(controller)
          if(!current.size)requests.delete(runtimeKey)
        }
      }).catch(()=>{})
    }
    const publishSaved=(event?:CustomEvent<string>)=>{
      if(!active||(event&&event.detail!==runtimeKey)||readGrant(interactiveGrantKey)!==configKey)return
      restoreCommand()
    }
    const listen=(event:MessageEvent)=>{
      const target=frame.current?.contentWindow
      if(!target)return
      const request=widgetMessage(event,target,token)
      if(request&&inFlight<8){
        inFlight++
        const respond=(ok:boolean,value:unknown)=>{if(active)target.postMessage({channel:'qijian-widget-v1',token,id:request.id,ok,...(ok?{value}:{error:String(value)})},'*')}
        void handleWidgetRequest(request,{person,id,approved:allow&&readGrant(grantKey)===configKey}).then(value=>respond(true,value),error=>respond(false,error)).finally(()=>inFlight--)
        return
      }
      if(!interactive)return
      const incoming=parseWidgetRealtimeMessage(event,target,token)
      if(!incoming)return
      const click=incoming.clickId+':'+incoming.kind
      if(seen.has(click)||received>=80)return
      received++
      seen.add(click)
      const now=Date.now()
      if(incoming.kind==='user_action'&&now-lastUserAction<600)return
      if(incoming.kind==='user_action')lastUserAction=now
      relay(incoming.kind,incoming.action,incoming.state,token+':'+click)
    }
    const receiveCommand=(event:Event)=>publishSaved(event as CustomEvent<string>)
    window.addEventListener('message',listen)
    window.addEventListener(commandChanged,receiveCommand)
    if(interactive){
      if(!readInteraction(runtimeKey,configKey))relay('app_opened',undefined,null,'open')
      else publishSaved()
    }
    return()=>{active=false;window.removeEventListener('message',listen);window.removeEventListener(commandChanged,receiveCommand)}
  },[person,id,token,allow,interactive,configKey,sessionId,grantKey,interactiveGrantKey,runtimeKey,srcDoc])
  return <div className="phone-custom-widget">
    <iframe title="自定义微件" sandbox="allow-scripts" referrerPolicy="no-referrer" ref={frame} srcDoc={srcDoc} onLoad={restoreCommand}/>
    <label><input type="checkbox" checked={allow} onChange={event=>{try{localStorage.setItem(grantKey,event.target.checked?configKey:'');setGrant(event.target.checked?configKey:null)}catch{/* Keep the prior grant if persistence failed. */}}}/>允许读取当前助手的私人上下文</label>
    {canInteract&&<label><input type="checkbox" checked={interactive} onChange={event=>{
      try{
        const enabled=event.target.checked
        localStorage.setItem(interactiveGrantKey,enabled?configKey:'')
        if(!enabled)requests.get(runtimeKey)?.forEach(controller=>controller.abort())
        setInteractiveGrant(enabled?configKey:null)
      }catch{/* Keep the previous preference if persistence failed. */}
    }}/>允许把此微件互动数据发给当前助手</label>}
  </div>
}
