import {useEffect,useMemo,useRef,useState} from 'react'
import DOMPurify from 'dompurify'
import {handleWidgetRequest,widgetMessage,widgetStorageKey} from '../widgetContext.mjs'
import {normalizeSandboxConfig,sandboxDocument} from '../sandboxWidget.mjs'

export function CustomSandboxWidget({person,id,state}:{person:string;id:string;state:Record<string,unknown>}) {
  const frame=useRef<HTMLIFrameElement>(null)
  const grantKey=widgetStorageKey(person,id)+'.grant'
  const configKey=JSON.stringify(normalizeSandboxConfig(state.config))
  const [grant,setGrant]=useState(()=>{try{return localStorage.getItem(grantKey)}catch{return null}})
  const allow=grant===configKey
  const [theme,setTheme]=useState<Record<string,string>>({})
  const token=useMemo(()=>crypto.randomUUID(),[configKey])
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
  const srcDoc=useMemo(()=>{
    const config=normalizeSandboxConfig(state.config)
    return sandboxDocument({...config,token,theme,html:DOMPurify.sanitize(config.html,{
      ALLOWED_TAGS:['div','span','p','strong','em','small','section','ul','li','button','input','textarea','label','select','option','output','br'],
      ALLOWED_ATTR:['class','id','type','placeholder','aria-label','value','data-action','data-input','data-output','disabled','checked'],ALLOW_DATA_ATTR:false,
    })})
  },[state.config,token,theme])
  useEffect(()=>{
    let active=true, inFlight=0
    const listen=(event:MessageEvent)=>{
      const target=frame.current?.contentWindow
      const request=widgetMessage(event,target||null,token)
      if(!request||!target||inFlight>=8)return
      inFlight++
      const respond=(ok:boolean,value:unknown)=>{if(active)target.postMessage({channel:'qijian-widget-v1',token,id:request.id,ok,...(ok?{value}:{error:String(value)})},'*')}
      void handleWidgetRequest(request,{person,id,approved:allow}).then(value=>respond(true,value),error=>respond(false,error)).finally(()=>inFlight--)
    }
    window.addEventListener('message',listen)
    return()=>{active=false;window.removeEventListener('message',listen)}
  },[person,id,token,allow,srcDoc])
  return <div className="phone-custom-widget">
    <iframe title="自定义微件" sandbox="allow-scripts" referrerPolicy="no-referrer" ref={frame} srcDoc={srcDoc}/>
    <label><input type="checkbox" checked={allow} onChange={event=>{try{localStorage.setItem(grantKey,event.target.checked?configKey:'');setGrant(event.target.checked?configKey:null)}catch{/* Keep the prior grant if persistence failed. */}}}/>允许读取当前助手的私人上下文</label>
  </div>
}
