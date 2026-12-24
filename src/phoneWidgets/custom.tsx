import {useLayoutEffect,useMemo,useRef,useState} from 'react'
import {openExternalUrl,openWidgetBrowser} from '../nativeSystem.mjs'
import {confirmDialog,alertDialog} from '../uiDialog'
import createDOMPurify from 'dompurify'
import {handleWidgetRequest,widgetMessage,widgetStorageKey} from '../widgetContext.mjs'
import {normalizeSandboxConfig,prepareSandboxMarkup,sandboxDocument,widgetLinkMessage} from '../sandboxWidget.mjs'
import {normalizeWidgetCommand,parseWidgetRealtimeMessage,runWidgetJob,type WidgetBridge,type WidgetEventKind,type WidgetJson,type WidgetUpdateCommand} from '../phoneWidgetBridge.mjs'
import {ordinaryRestoreWriteError} from '../restoreWriteGate.mjs'

// RichText has its own stricter policy and global hooks. Do not share their purifier.
const widgetPurifier=createDOMPurify(window)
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

type WidgetProps={person:string;id:string;state:Record<string,unknown>;onEvent?:WidgetBridge}
export function CustomSandboxWidget(props:WidgetProps){
  // Two assistants may have identical component IDs and config. Never reuse
  // the same Worker (with its old context) across either scope boundary.
  return <WidgetFrame key={JSON.stringify([props.person,props.id])} {...props}/>
}
function WidgetFrame({person,id,state,onEvent}:WidgetProps) {
  const container=useRef<HTMLDivElement>(null)
  const frame=useRef<HTMLIFrameElement>(null)
  const callback=useRef(onEvent)
  callback.current=onEvent
  const key=widgetStorageKey(person,id)
  const interactiveGrantKey=key+'.interactive.grant',runtimeKey=key+'.interactive-state'
  const configKey=JSON.stringify(normalizeSandboxConfig(state.config))
  const config=useMemo(()=>normalizeSandboxConfig(JSON.parse(configKey)),[configKey])
  const [interactiveGrant,setInteractiveGrant]=useState(()=>readGrant(interactiveGrantKey))
  const canInteract=config.realtime===true&&!!onEvent
  const interactive=canInteract&&interactiveGrant===configKey
  const [theme,setTheme]=useState<Record<string,string>|null>(null)
  const themeKey=JSON.stringify(theme)
  const token=useMemo(()=>crypto.randomUUID(),[configKey,themeKey])
  const sessionId=useMemo(()=>crypto.randomUUID(),[configKey])
  const nextTime=()=>requestClock=Math.max(Date.now(),requestClock+1)
  useLayoutEffect(()=>{
    const shell=container.current?.closest('.qj-preview') || document.documentElement
    const root=container.current?.closest('.assistant-theme-scope') || shell
    const standalone=!!container.current?.closest('.phone-open-widget')
    const themeTokens={ink:'text-primary',surface:'bg-surface',panel:'surface-elevated',accent:'accent-color',line:'border-color',field:'bg-subtle',muted:'text-secondary',radius:'radius-control'}
    const refresh=()=>{
      const css=getComputedStyle(root)
      const next=Object.fromEntries(Object.entries(themeTokens).map(([key,alias])=>
        ['--'+key,(css.getPropertyValue('--'+alias)||css.getPropertyValue('--'+key)).trim()]).filter(([,value])=>value&&value!=='transparent'))
      next['--font-family']=css.fontFamily
      if(standalone) next['--widget-page-background']='transparent'
      setTheme(old=>JSON.stringify(old)===JSON.stringify(next)?old:next)
    }
    refresh()
    const observer=new MutationObserver(refresh)
    for(const element of new Set([root,shell,document.documentElement])){
      observer.observe(element,{attributes:true,attributeFilter:['style','class','data-theme']})
    }
    return ()=>observer.disconnect()
  },[])
  const markup=useMemo(()=>prepareSandboxMarkup(config.html,(markup,options)=>widgetPurifier.sanitize(markup,options)),[config.html])
  const srcDoc=useMemo(()=>theme?sandboxDocument({...config,token,theme,...markup}):null,[config,token,theme,markup])

  const restoreCommand=()=>{
    if(!interactive||readGrant(interactiveGrantKey)!==configKey)return
    const saved=readInteraction(runtimeKey,configKey)
    if(saved?.command)frame.current?.contentWindow?.postMessage({channel:realtimeChannel,token,kind:'command',command:saved.command},'*')
  }
  useLayoutEffect(()=>{
    if(!srcDoc)return
    let active=true, inFlight=0,lastUserAction=0,received=0
    const seen=new Set<string>()
    const linkPrompt=new AbortController()
    let askingLink=false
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
          if(ordinaryRestoreWriteError(localStorage))return // journal 期间微件命令状态不落盘拼代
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
    let sharedContext:ReturnType<typeof handleWidgetRequest>|undefined
    const listen=(event:MessageEvent)=>{
      const target=frame.current?.contentWindow
      if(!target)return
      const url=widgetLinkMessage(event,target,token,markup.links)
      if(url){
        if(askingLink)return
        askingLink=true
        void confirmDialog({title:'打开外部网页',message:url,confirmLabel:'在浏览器打开'},linkPrompt.signal).then(confirmed=>{
          if(!active||!confirmed)return
          if(openWidgetBrowser(url)||openExternalUrl(url))return
          const link=document.createElement('a')
          link.href=url
          link.target='_blank'
          link.rel='noopener noreferrer'
          link.click()
        }).catch(()=>{if(active)void alertDialog('无法打开外部网页，请在浏览器手动打开。')}).finally(()=>{askingLink=false})
        return
      }
      const request=widgetMessage(event,target,token)
      if(request){
        if(inFlight>=8){
          target.postMessage({channel:'qijian-widget-v1',token,id:request.id,ok:false,error:'微件请求太多，请稍后重试'},'*')
          return
        }
        inFlight++
        const respond=(ok:boolean,value:unknown)=>{if(active)target.postMessage({channel:'qijian-widget-v1',token,id:request.id,ok,...(ok?{value}:{error:String(value)})},'*')}
        const resolve=()=>handleWidgetRequest(request,{person,id,approved:true})
        const work=request.op==='context'
          ? (sharedContext??=resolve().finally(()=>{sharedContext=undefined}))
          : resolve()
        void work.then(value=>respond(true,value),error=>respond(false,error instanceof Error?error.message:'微件请求失败')).finally(()=>inFlight--)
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
    return()=>{active=false;linkPrompt.abort();window.removeEventListener('message',listen);window.removeEventListener(commandChanged,receiveCommand)}
  },[person,id,token,interactive,configKey,sessionId,interactiveGrantKey,runtimeKey,srcDoc,markup])
  return <div ref={container} className="phone-custom-widget">
    {srcDoc&&<iframe title="自定义微件" sandbox="allow-scripts" referrerPolicy="no-referrer" ref={frame} srcDoc={srcDoc} onLoad={restoreCommand}/>}
    {canInteract&&<label><input type="checkbox" checked={interactive} onChange={event=>{
      try{
        const enabled=event.target.checked
        if(ordinaryRestoreWriteError(localStorage))throw Error('恢复未完成')
        localStorage.setItem(interactiveGrantKey,enabled?configKey:'')
        if(!enabled)requests.get(runtimeKey)?.forEach(controller=>controller.abort())
        setInteractiveGrant(enabled?configKey:null)
      }catch{/* Keep the previous preference if persistence failed. */}
    }}/>允许把此微件互动数据发给当前助手</label>}
  </div>
}
